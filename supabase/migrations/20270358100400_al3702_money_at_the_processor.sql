-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Only functions are created or replaced. No table is touched and no row is read by the file itself.
-- AL-3702 for books in Asym (native fund accounting): what stands at the payment processor.
--
-- 1. public.read_processor_money tells what the books hold at the processor and on its way to
--    the bank, by Fund, beside what the processor's own records come to.
-- 2. It says what makes the difference: each movement whose entry is missing or has another
--    amount, by the reason that the review of the payouts gives it
--    (private.accounting_payout_members), each entry whose money the processor's records don't
--    have, and opening balances that differ. The parts add up to the difference. What is left
--    after them is told as what Core can't explain (unexplained) and never hidden in a part.
-- 3. The processor's side is NULL while its records haven't been read as far as the opening of
--    the books. An unknown amount is never shown as nothing.
-- 4. tenant_guard.read_payout gets one more key, in_books: which steps of a payout the books
--    hold, and whether the opening balances do. NULL where the books aren't kept in Asym.
--
-- It only reads. A movement in another currency than the US dollar isn't compared: the payouts
-- name it as such.
--
-- Locks. None but those of every read by a person. The whole comparison is one statement of
-- the caller, so all of it is from one moment.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at CREATE FUNCTION
-- with SQLSTATE 42723 (duplicate_function) and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('public.read_processor_money(uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270358100400_al3702_money_at_the_processor.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_processor_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_opening_date DATE
)
RETURNS JSONB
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
  v_opening JSONB := private.native_opening_at_processor(
    p_tenant_id, p_legal_entity_id, p_opening_date);
  v_read BOOLEAN := (v_opening ->> 'read')::BOOLEAN IS TRUE;
  v_accounts UUID[];
  v_known_until TIMESTAMPTZ;
  v_money JSONB;
BEGIN
  SELECT COALESCE(pg_catalog.max(le.tax_time_zone), 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  SELECT pg_catalog.array_agg(a.id),
         CASE WHEN pg_catalog.bool_and(a.complete_until IS NOT NULL
                                       AND a.payouts_complete_until IS NOT NULL)
           THEN pg_catalog.min(LEAST(a.complete_until, a.payouts_complete_until)) END
    INTO v_accounts, v_known_until
    FROM private.settlement_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.legal_entity_id = p_legal_entity_id
     AND (a.livemode OR private.accounting_environment() IN ('disposable', 'shared'));

  WITH line AS MATERIALIZED (
    SELECT e.origin, e.posting_intent_id AS intent_id, l.fund_id,
           CASE l.account_role WHEN 'processor_clearing'
             THEN COALESCE(l.debit_amount, -l.credit_amount) ELSE 0 END AS there,
           CASE l.account_role WHEN 'payout_in_transit'
             THEN COALESCE(l.debit_amount, -l.credit_amount) ELSE 0 END AS on_its_way
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND l.account_role IN ('processor_clearing', 'payout_in_transit')
  ), booked AS MATERIALIZED (
    SELECT l.intent_id, pg_catalog.sum(l.there)::BIGINT AS there,
           pg_catalog.sum(l.on_its_way)::BIGINT AS on_its_way
      FROM line AS l
     WHERE l.intent_id IS NOT NULL
     GROUP BY l.intent_id
  ), newest AS MATERIALIZED (
    SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
           c.settlement_account_id AS account_id, c.component_id AS id, c.type,
           c.reporting_category, c.currency, c.fee, c.net, c.provider_created_at AS created_at
      FROM private.settlement_components AS c
     WHERE v_read AND c.settlement_account_id = ANY (v_accounts)
     ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
              c.revision DESC
  ), kind AS MATERIALIZED (
    SELECT k.type, k.reporting_category,
           private.settlement_component_class(k.type, k.reporting_category) AS class
      FROM (SELECT DISTINCT n.type, n.reporting_category FROM newest AS n) AS k
  ), later AS MATERIALIZED (
    SELECT d.settlement_account_id AS account_id, d.component_id AS id
      FROM private.accounting_payments_decided_later(
             p_tenant_id, p_legal_entity_id, p_opening_date, v_opening_zone, NULL) AS d
     WHERE v_read
  ), since AS MATERIALIZED (
    -- What the opening balances have no part in.
    SELECT n.account_id, n.id, n.net,
           CASE WHEN k.class IN ('provider_fee', 'tax') THEN n.net ELSE -n.fee END AS cost,
           (k.class IN ('payout', 'payout_reversal')) IS TRUE AS of_a_payout
      FROM newest AS n
      JOIN kind AS k ON k.type = n.type AND k.reporting_category = n.reporting_category
     WHERE n.currency = 'usd'
       AND ((n.created_at AT TIME ZONE v_opening_zone)::DATE >= p_opening_date
         OR (n.account_id, n.id) IN (SELECT l.account_id, l.id FROM later AS l))
  ), settled AS MATERIALIZED (
    -- What a booked payout took. It was judged then, and only its cost can still change. When it
    -- took nothing but the cost, the rest of the movement is judged like any other.
    SELECT i.settlement_account_id AS account_id, t.component_id AS id, t.posting_intent_id AS intent_id,
           o.component_id IS NOT NULL AS of_the_cost
      FROM (
        SELECT s.payout_intent_id, s.component_id, s.posting_intent_id
          FROM private.accounting_payout_sources AS s WHERE s.tenant_id = p_tenant_id
        UNION ALL
        SELECT c.payout_intent_id, c.component_id, c.posting_intent_id
          FROM private.accounting_payout_counted AS c WHERE c.tenant_id = p_tenant_id
      ) AS t
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = t.payout_intent_id
      JOIN private.accounting_posting_intents AS o
        ON o.tenant_id = p_tenant_id AND o.id = t.posting_intent_id
     WHERE i.legal_entity_id = p_legal_entity_id
  ), judged AS MATERIALIZED (
    SELECT o.account_id, m.component_id AS id, m.reason, m.posting_intent_ids
      FROM (
        SELECT s.account_id, pg_catalog.array_agg(s.id) AS ids
          FROM since AS s
         WHERE NOT s.of_a_payout
           AND ((s.account_id, s.id, s.net = s.cost) IN (
             SELECT t.account_id, t.id, t.of_the_cost FROM settled AS t)) IS NOT TRUE
         GROUP BY s.account_id
      ) AS o
     CROSS JOIN LATERAL private.accounting_payout_members(
       p_tenant_id, p_legal_entity_id, o.account_id, NULL, NULL, p_opening_date, NULL,
       o.ids) AS m
  ), sent AS MATERIALIZED (
    SELECT n.payout, (n.payout).settlement_account_id AS account_id,
           (n.payout).payout_id AS id, (n.payout).amount AS amount,
           CASE WHEN (n.payout).status IN ('pending', 'in_transit')
             THEN (n.payout).amount ELSE 0 END
             - CASE WHEN d.left_before AND NOT d.arrived_before AND NOT d.returned_before
               THEN (n.payout).amount ELSE 0 END AS moved
      FROM (
        SELECT DISTINCT ON (p.settlement_account_id, p.payout_id) p AS payout
          FROM private.processor_payouts AS p
         WHERE v_read AND p.settlement_account_id = ANY (v_accounts)
         ORDER BY p.settlement_account_id, p.payout_id, p.revision DESC
      ) AS n
     CROSS JOIN LATERAL private.accounting_payout_days(
             n.payout, v_zone, v_opening_zone, p_opening_date) AS d
     WHERE (n.payout).currency = 'usd'
  ), step AS MATERIALIZED (
    SELECT i.id AS intent_id, i.settlement_account_id AS account_id, i.payout_id,
           COALESCE(u.source_event, i.source_event) AS event
      FROM private.accounting_posting_intents AS i
      LEFT JOIN private.accounting_posting_intents AS u
        ON i.source_event = 'payout_taken_back'
       AND u.tenant_id = i.tenant_id
       AND u.id = i.payout_intent_id
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.payout_id IS NOT NULL
  ), tied AS MATERIALIZED (
    -- Which entry stands for which movement, each entry once: a gift can have several tries. A
    -- cost is told apart, because it may come later.
    SELECT i.settlement_account_id AS account_id, i.component_id AS id, i.id AS intent_id,
           TRUE AS of_the_cost
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.component_id IS NOT NULL
    UNION ALL
    SELECT d.account_id, d.id, d.intent_id, FALSE
      FROM (
        SELECT DISTINCT ON (o.intent_id) o.account_id, o.id, o.intent_id
          FROM (
            SELECT t.account_id, t.id, t.intent_id, TRUE AS taken FROM settled AS t
            UNION
            SELECT j.account_id, j.id, i.id, FALSE FROM judged AS j
             CROSS JOIN LATERAL pg_catalog.unnest(j.posting_intent_ids) AS i(id)
            UNION
            SELECT v.settlement_account_id, v.component_id, i.id, FALSE
              FROM private.accounting_dispute_moves(p_tenant_id, v_accounts, NULL) AS v
             CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
            UNION
            SELECT s.account_id, CASE s.event WHEN 'payout_left' THEN (p.payout).balance_transaction_id
                     ELSE (p.payout).failure_balance_transaction_id END, s.intent_id, FALSE
              FROM step AS s
              JOIN sent AS p ON p.account_id = s.account_id AND p.id = s.payout_id
             WHERE s.event IN ('payout_left', 'payout_returned')
          ) AS o
         WHERE NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = p_tenant_id AND i.id = o.intent_id AND i.component_id IS NOT NULL)
         -- The movement that a payout took it for comes first.
         ORDER BY o.intent_id, o.taken DESC, o.account_id, o.id COLLATE "C"
      ) AS d
  ), stands AS MATERIALIZED (
    SELECT t.account_id, t.id,
           COALESCE(pg_catalog.sum(b.there) FILTER (WHERE NOT t.of_the_cost), 0) AS amount,
           COALESCE(pg_catalog.sum(b.there) FILTER (WHERE t.of_the_cost), 0) AS cost
      FROM tied AS t
      JOIN booked AS b ON b.intent_id = t.intent_id
     GROUP BY t.account_id, t.id
  ), compared AS MATERIALIZED (
    SELECT s.account_id, s.id, s.of_a_payout,
           s.net - s.cost - COALESCE(b.amount, 0) AS amount,
           s.cost - COALESCE(b.cost, 0) AS cost
      FROM since AS s
      LEFT JOIN stands AS b ON b.account_id = s.account_id AND b.id = s.id
     WHERE s.net - s.cost <> COALESCE(b.amount, 0) OR s.cost <> COALESCE(b.cost, 0)
  ), unready AS MATERIALIZED (
    SELECT o.account_id, r.component_id AS id
      FROM (
        SELECT c.account_id, pg_catalog.array_agg(c.id) AS ids
          FROM compared AS c
         WHERE c.cost <> 0
           AND ((c.account_id, c.id) IN (SELECT j.account_id, j.id FROM judged AS j)) IS NOT TRUE
         GROUP BY c.account_id
      ) AS o
     CROSS JOIN LATERAL private.accounting_costs_to_release(p_tenant_id, o.account_id, o.ids) AS r
     WHERE r.amount IS NULL
  ), reasons AS (
    -- One movement can have a separate cost. Keep both answers in one lookup.
    SELECT j.account_id, j.id,
           pg_catalog.max(j.reason) FILTER (WHERE j.posting_intent_ids IS NOT NULL) AS reason,
           pg_catalog.bool_or(j.posting_intent_ids IS NOT NULL) AS has_movement,
           pg_catalog.bool_or(j.posting_intent_ids IS NULL) AS has_cost
      FROM judged AS j
     GROUP BY j.account_id, j.id
  ), found AS (
    SELECT 'there' AS place, p.reason, p.amount
      FROM compared AS c
      LEFT JOIN reasons AS j ON j.account_id = c.account_id AND j.id = c.id
      LEFT JOIN unready AS u ON u.account_id = c.account_id AND u.id = c.id
     CROSS JOIN LATERAL (VALUES
       (CASE WHEN c.of_a_payout THEN 'payout_not_released'
             WHEN j.has_movement IS NOT TRUE THEN 'left_behind' ELSE j.reason END,
        CASE WHEN j.has_movement IS NOT TRUE OR j.has_cost THEN c.amount
             WHEN j.reason NOT IN ('cost_not_released', 'cost_not_ready')
               THEN c.amount + c.cost ELSE 0 END),
       (CASE WHEN j.reason = 'cost_not_ready' OR u.id IS NOT NULL THEN 'cost_not_ready'
             ELSE 'cost_not_released' END,
        CASE WHEN j.has_cost IS NOT TRUE AND j.reason NOT IN ('cost_not_released', 'cost_not_ready') THEN 0
          ELSE c.cost END)) AS p(reason, amount)
    UNION ALL
    SELECT 'there', 'not_at_the_processor', -b.there
      FROM booked AS b
     WHERE v_read
       AND (b.intent_id IN (
         SELECT t.intent_id FROM tied AS t
           JOIN since AS s ON s.account_id = t.account_id AND s.id = t.id)) IS NOT TRUE
    UNION ALL
    SELECT 'on_its_way', CASE o.event WHEN 'payout_left' THEN 'payout_not_released'
             WHEN 'payout_arrived' THEN 'arrival_not_released'
             WHEN 'payout_returned' THEN 'return_not_released' ELSE 'amount_differs' END,
           p.moved - COALESCE(b.on_its_way, 0)
      FROM sent AS p
      LEFT JOIN (
        SELECT s.account_id, s.payout_id, pg_catalog.sum(k.on_its_way) AS on_its_way
          FROM step AS s JOIN booked AS k ON k.intent_id = s.intent_id
         GROUP BY s.account_id, s.payout_id
      ) AS b ON b.account_id = p.account_id AND b.payout_id = p.id
      LEFT JOIN (
        SELECT DISTINCT ON (o.settlement_account_id, o.payout_id)
               o.settlement_account_id AS account_id, o.payout_id, o.event
          FROM private.accounting_payouts_open(
                 p_tenant_id, p_legal_entity_id, p_opening_date, NULL, NULL) AS o
         WHERE o.kept_out IS NULL
         ORDER BY o.settlement_account_id, o.payout_id, o.place
      ) AS o ON o.account_id = p.account_id AND o.payout_id = p.id
    UNION ALL
    SELECT o.place, 'opening_differs', o.told - o.held
      FROM (
        SELECT pg_catalog.sum(l.there) AS there, pg_catalog.sum(l.on_its_way) AS on_its_way
          FROM line AS l WHERE l.origin = 'opening'
      ) AS h
     CROSS JOIN LATERAL (VALUES
       ('there', (v_opening ->> 'amount')::BIGINT, COALESCE(h.there, 0)),
       ('on_its_way', (v_opening ->> 'on_its_way')::BIGINT, COALESCE(h.on_its_way, 0))
     ) AS o(place, told, held)
     WHERE v_read
  ), part AS (
    SELECT f.place, f.reason, pg_catalog.count(*) AS count,
           pg_catalog.sum(f.amount)::BIGINT AS amount
      FROM found AS f
     WHERE f.amount <> 0
     GROUP BY f.place, f.reason
  ), side AS (
    SELECT p.name,
           (SELECT COALESCE(pg_catalog.sum(CASE p.name WHEN 'there' THEN l.there
                     ELSE l.on_its_way END), 0) FROM line AS l)::BIGINT AS books,
           CASE WHEN v_read THEN CASE p.name
             WHEN 'there' THEN (v_opening ->> 'amount')::BIGINT
               + (SELECT COALESCE(pg_catalog.sum(s.net), 0) FROM since AS s)
             ELSE (v_opening ->> 'on_its_way')::BIGINT
               + (SELECT COALESCE(pg_catalog.sum(s.moved), 0) FROM sent AS s) END END::BIGINT
             AS processor
      FROM (VALUES ('there'), ('on_its_way')) AS p(name)
  )
  SELECT pg_catalog.jsonb_build_object(
    'accounts', COALESCE(pg_catalog.cardinality(v_accounts), 0),
    'known_until', v_known_until,
    'funds', (
      SELECT private.accounting_funds_named(p_tenant_id, COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', f.fund_id, 'there', f.there, 'on_its_way', f.on_its_way)
               ORDER BY f.fund_id), '[]'::JSONB))
        FROM (
          SELECT l.fund_id, pg_catalog.sum(l.there)::BIGINT AS there,
                 pg_catalog.sum(l.on_its_way)::BIGINT AS on_its_way
            FROM line AS l GROUP BY l.fund_id
        ) AS f
       WHERE f.there <> 0 OR f.on_its_way <> 0)
  ) || (
    SELECT pg_catalog.jsonb_object_agg(s.name, pg_catalog.jsonb_build_object(
             'books', s.books,
             'processor', s.processor,
             'explained', e.parts,
             'unexplained', s.processor - s.books - e.amount))
      FROM side AS s
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.jsonb_agg(
                pg_catalog.jsonb_build_object(
                  'reason', p.reason, 'count', p.count, 'amount', p.amount)
                ORDER BY p.reason COLLATE "C"), '[]'::JSONB) AS parts,
              COALESCE(pg_catalog.sum(p.amount), 0)::BIGINT AS amount
         FROM part AS p WHERE p.place = s.name
     ) AS e
  ) INTO v_money;

  RETURN v_money;
END;
$$;
ALTER FUNCTION private.accounting_processor_money(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_processor_money(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_processor_money(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_processor_money(UUID, UUID, BIGINT, DATE) IS
  'What the books hold at the processor (there) and on its way to the bank, by Fund, beside what the processor''s records come to and the reasons that make the difference. unexplained is what no reason covers, and processor is NULL while the records don''t reach the opening of the books (AL-3702).';

CREATE FUNCTION private.accounting_payout_in_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_settlement_account_id UUID,
  p_payout_id TEXT
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'opening', (
      -- The opening balances have no money in another currency and no test money.
      SELECT CASE WHEN p.currency <> 'usd' OR p.amount = 0
                    OR (a.livemode OR private.accounting_environment()
                          IN ('disposable', 'shared')) IS NOT TRUE THEN NULL
                  WHEN d.returned_before THEN 'processor_clearing'
                  WHEN d.arrived_before THEN 'bank'
                  WHEN d.left_before AND NOT d.arrived_before THEN 'payout_in_transit' END
        FROM private.processor_payouts AS p
        JOIN private.settlement_accounts AS a ON a.id = p.settlement_account_id
        LEFT JOIN public.legal_entities AS le
          ON le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
       CROSS JOIN LATERAL private.accounting_payout_days(
               p, COALESCE(le.tax_time_zone, 'UTC'), private.accounting_opening_zone(
                 p_tenant_id, p_legal_entity_id, n.opening_date), n.opening_date) AS d
       WHERE p.settlement_account_id = p_settlement_account_id AND p.payout_id = p_payout_id
       ORDER BY p.revision DESC LIMIT 1),
    'steps', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'event', i.source_event, 'entry_id', e.id, 'entry_date', e.entry_date,
                 'by_hand', i.payout_by_hand)
               ORDER BY e.entry_date, e.posted_at, i.source_event COLLATE "C"), '[]'::JSONB)
        FROM private.accounting_posting_intents AS i
        JOIN private.accounting_entries AS e
          ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
       WHERE i.tenant_id = p_tenant_id
         AND i.legal_entity_id = p_legal_entity_id
         AND i.settlement_account_id = p_settlement_account_id
         AND i.payout_id = p_payout_id
         AND i.source_event <> 'payout_taken_back'
         AND e.native_preparation = n.preparation
         AND NOT private.accounting_payout_undone(i.tenant_id, i.id)))
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS n
      ON n.tenant_id = p_tenant_id
     AND n.legal_entity_id = p_legal_entity_id
     AND n.preparation = b.native_preparation
   WHERE b.state = 'native';
$$;
ALTER FUNCTION private.accounting_payout_in_books(UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_payout_in_books(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_in_books(UUID, UUID, UUID, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_in_books(UUID, UUID, UUID, TEXT) IS
  'Which steps of a payout the books hold, each with its entry, and which account of the opening balances has it when it had left before the books opened. NULL where the books aren''t kept in Asym (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_processor_money(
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
    'legal_entity_id', v_scope.legal_entity_id
  ) || private.accounting_processor_money(
    v_ctx.tenant_id, v_scope.legal_entity_id, v_scope.native_preparation, v_scope.opening_date);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_processor_money(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_processor_money(UUID, UUID) TO authenticated;
COMMENT ON FUNCTION tenant_guard.read_processor_money(UUID, UUID) IS
  'What the books hold at the payment processor and on its way to the bank, by Fund, beside the processor''s own records, and what makes the difference. Needs accounting.view (AL-3702).';
RESET ROLE;

-- The function below changes in the named places only, so whatever else its text says stays.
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
      ('tenant_guard.read_payout(uuid,uuid,text,text,integer)', 1,
       $old$  SELECT e.entry,
$old$,
       $new$  SELECT e.entry,
         private.accounting_payout_in_books(
           v_ctx.tenant_id, v_entity, e.settlement_account_id, e.payout_id) AS in_books,
$new$),
      ('tenant_guard.read_payout(uuid,uuid,text,text,integer)', 2,
       $old$    'balance_window', v_payout.balance_window,
$old$,
       $new$    'balance_window', v_payout.balance_window,
    'in_books', v_payout.in_books,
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

CREATE FUNCTION public.read_processor_money(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_processor_money(p_tenant_id, p_legal_entity_id);
$$;
REVOKE ALL ON FUNCTION public.read_processor_money(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_processor_money(UUID, UUID) TO authenticated;
COMMENT ON FUNCTION public.read_processor_money(UUID, UUID) IS
  'What the books hold at the payment processor and on its way to the bank, by Fund, beside the processor''s own records, and what makes the difference (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
