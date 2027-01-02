-- EXPAND-EXCEPTION: The two invoker readers are private. Adding an OUT column requires replacing each in the same transaction with identical inputs, owner and grants. The REVOKEs remove default grants before granting the guard access. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Only catalog objects change. No application rows are read or written.
-- AL-3702. The processor names an instant payout on both sides of its loan. Neither side
-- is a returned payout. An automatic payout by balance must equal what is available to
-- the cent, even when a preceding instant payout counted a gift before it was available.
-- Keep the whole balance by Fund and record the part still unavailable in the intent.
-- The next payout starts with that same whole balance and counts each movement once.
-- Payouts matched to new gifts alone do not use this rule.
--
-- Recovery. A failure rolls back this transaction. To see whether it committed:
-- SELECT to_regprocedure('private.accounting_balance_shares(jsonb,bigint,boolean,bigint,jsonb)');
-- A second run fails on the existing domain (42710). Undo before 909 with
-- rollback_20270357366921_al3702_instant_payouts.sql. After using the new rule repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 909 already has its undo. Its DROP TABLE must refuse while this migration stands.
-- This dependency on the row type holds no data and gives no access to the table.
CREATE DOMAIN private.undo_20270357366921_before_20270357366909 AS private.bank_evidence_exceptions;
REVOKE ALL ON DOMAIN private.undo_20270357366921_before_20270357366909 FROM PUBLIC;

-- A whole balance always sweeps. Otherwise an automatic payout must leave the exact
-- signed movements that are not yet available, including their own Funds' costs.
CREATE FUNCTION private.accounting_balance_shares(
  p_held JSONB, p_amount BIGINT, p_automatic BOOLEAN, p_unavailable BIGINT, p_pending JSONB,
  OUT shares JSONB, OUT rule TEXT)
RETURNS RECORD
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT s.shares, s.rule
    FROM private.accounting_balance_shares(p_held, p_amount, p_automatic) AS s
   WHERE p_unavailable IS NULL AND p_pending IS NULL
  UNION ALL
  SELECT private.accounting_shares_joined(p_held, p_pending, -1), 'shared'
   WHERE p_automatic AND p_unavailable > 0
     AND p_unavailable = private.accounting_shares_total(p_pending)
     AND p_amount = private.accounting_shares_total(p_held) - p_unavailable;
$$;
REVOKE ALL ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT, JSONB) IS
  'What each Fund pays after setting aside movements still due (AL-3702).';

-- The processor records the loan, its funding and the debit in the same second.
-- Neither the lexical order of their IDs nor a missing source on reversal breaks the pair.
CREATE FUNCTION private.accounting_before_payout(
  p_moved TIMESTAMPTZ, p_class TEXT, p_component TEXT, p_paid TIMESTAMPTZ, p_debit TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_moved < p_paid OR (p_moved = p_paid AND (
    p_class IS NOT DISTINCT FROM 'advance' OR p_component COLLATE "C" < p_debit COLLATE "C"));
$$;
REVOKE ALL ON FUNCTION private.accounting_before_payout(TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_before_payout(TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_before_payout(TIMESTAMPTZ, TEXT, TEXT, TIMESTAMPTZ, TEXT) IS
  'Whether a processor movement precedes the payout, including both sides of its loan (AL-3702).';

CREATE FUNCTION private.accounting_payout_goes_by_balance(
  p_account_id UUID, p_payout_id TEXT, p_state TEXT, p_snapshot_revision INTEGER,
  p_in_release JSONB)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE p_state
    WHEN 'not_attributable' THEN TRUE
    WHEN 'differs' THEN EXISTS (
      SELECT 1
        FROM private.settlement_snapshot_members AS m
        JOIN private.processor_payouts AS p
          ON p.settlement_account_id = m.settlement_account_id
         AND p.balance_transaction_id = m.component_id
         AND p.payout_id <> m.payout_id
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND NOT private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status))
    WHEN 'exact' THEN EXISTS (
      -- A list can take only whole movements. Once a balance payout has shared one,
      -- even a list without a loan must go by the remaining balance. Review also sees
      -- the components of earlier payouts being prepared for the same release.
      SELECT 1
        FROM private.settlement_snapshot_members AS m
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND (p_in_release @> pg_catalog.jsonb_build_array(
                pg_catalog.jsonb_build_object('component_id', m.component_id))
           OR EXISTS (
           SELECT 1
             FROM private.accounting_payout_balances AS b
             JOIN private.accounting_posting_intents AS j
               ON j.tenant_id = b.tenant_id AND j.id = b.payout_intent_id
             JOIN private.accounting_release_gifts AS g
               ON g.tenant_id = b.tenant_id AND g.posting_intent_id = b.payout_intent_id
             JOIN private.accounting_releases AS r
               ON r.tenant_id = g.tenant_id AND r.id = g.release_id
            WHERE b.settlement_account_id = p_account_id
              AND ((private.accounting_payout_balance_text(j) -> 'opening_movements')
                     @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('component_id', m.component_id))
                OR EXISTS (
                  SELECT 1 FROM private.accounting_payout_counted AS k
                   WHERE k.tenant_id = b.tenant_id AND k.payout_intent_id = b.payout_intent_id
                     AND k.component_id = m.component_id))
              -- At commit and after a restore, stop before this payout. A later
              -- correction can name a component that this list took whole.
              AND NOT EXISTS (
                SELECT 1
                  FROM private.accounting_posting_intents AS i
                  JOIN private.accounting_release_gifts AS o
                    ON o.tenant_id = i.tenant_id AND o.posting_intent_id = i.id
                  JOIN private.accounting_releases AS a
                    ON a.tenant_id = o.tenant_id AND a.id = o.release_id
                 WHERE i.tenant_id = b.tenant_id AND i.settlement_account_id = p_account_id
                   AND i.payout_id = p_payout_id AND i.source_event = 'payout_left'
                   AND (a.sequence, o.ordinal) <= (r.sequence, g.ordinal))))) OR (
      SELECT pg_catalog.sum(c.net) <> 0
        FROM private.settlement_snapshot_members AS m
        JOIN private.settlement_components AS c
          ON c.settlement_account_id = m.settlement_account_id
         AND c.component_id = m.component_id
         AND c.revision = m.component_revision
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND c.reporting_category IN ('advance', 'advance_funding')) IS TRUE
    ELSE FALSE END;
$$;
REVOKE ALL ON FUNCTION private.accounting_payout_goes_by_balance(UUID, TEXT, TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_goes_by_balance(UUID, TEXT, TEXT, INTEGER, JSONB)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_goes_by_balance(UUID, TEXT, TEXT, INTEGER, JSONB) IS
  'Whether to share by balance, including earlier movements in the current release (AL-3702).';

-- Build each complete definition before replacing it. Stop if a fragment has changed
-- or occurs more than once. Only the two readers with a new result type need a DROP.
DO $patch$
DECLARE
  change RECORD;
  fragment TEXT[];
  v_definition TEXT;
  v_comment TEXT;
BEGIN
  FOR change IN
    SELECT v.*
      FROM (VALUES
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer,text[])', FALSE, ARRAY[
        [$old$ELSE l.declared_return END AS conflict$old$,
         $new$ELSE l.declared_return AND k.class IS DISTINCT FROM 'advance' END AS conflict$new$]
      ]),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', TRUE, ARRAY[
        [$old$OUT later_change bigint)$old$,
         $new$OUT later_change bigint, OUT unavailable bigint, OUT pending jsonb, OUT opening_movements jsonb, OUT unknown_gifts jsonb)$new$],
        [$old$n.net, n.created_at, n.recorded_at, n.revised,$old$,
         $new$n.net, n.created_at, n.recorded_at, n.revised, n.available_on,$new$],
        [$old$t.net, t.revised, t.early, t.available,$old$,
         $new$t.net, t.revised, t.early, t.available, t.available_on,$new$],
        [$old$(n.created_at, n.id COLLATE "C")
              < ((p_before).provider_created_at, (p_before).component_id COLLATE "C")$old$,
         $new$private.accounting_before_payout(n.created_at, k.class, n.id,
              (p_before).provider_created_at, (p_before).component_id)$new$],
        [$old$(n.created_at, n.id COLLATE "C")
             < ((p_debit).provider_created_at, (p_debit).component_id COLLATE "C")$old$,
         $new$private.accounting_before_payout(n.created_at, k.class, n.id,
             (p_debit).provider_created_at, (p_debit).component_id)$new$],
        [$old$(t.created_at, t.id COLLATE "C")
             < ((p_before).provider_created_at, (p_before).component_id COLLATE "C")$old$,
         $new$private.accounting_before_payout(t.created_at, t.class, t.id,
             (p_before).provider_created_at, (p_before).component_id)$new$],
        [$old$(c.created_at, m.id COLLATE "C") < (e.created_at, e.id COLLATE "C")$old$,
         $new$private.accounting_before_payout(c.created_at, c.class, m.id, e.created_at, e.id)$new$],
        [$old$  ), unready AS MATERIALIZED ($old$,
         $new$  ), pending AS MATERIALIZED (
    -- Use the fee at the debit just as held does, including on the retry with later costs.
    -- Exclude future gifts that have not entered the balance at all.
    SELECT n.id, n.class, n.early AND NOT EXISTS (
             SELECT 1 FROM later AS l WHERE l.id = n.id) AS before,
           (n.available_on AT TIME ZONE 'UTC')::DATE AS due,
           n.net + COALESCE(r.latest - r.fee, 0) AS net
      FROM known AS n
      LEFT JOIN revised AS r ON r.id = n.id AND (p_booked ->> 'latest') IS NULL
     WHERE (n.seen OR n.available) AND n.class <> 'payout'
       AND n.available_on > (p_debit).provider_created_at
       AND EXISTS (
         SELECT 1 FROM private.processor_payouts AS q
          WHERE q.settlement_account_id = (p_debit).settlement_account_id
            AND q.method = 'instant'
            AND q.balance_transaction_id IN (
              SELECT k.id FROM known AS k WHERE k.class = 'payout'))
  ), opening AS MATERIALIZED (
    -- The approved processor account is by Fund. A single Fund is conclusive.
    -- With several Funds the aggregate alone cannot identify individual gifts.
    SELECT o.*, pg_catalog.count(*) OVER () AS funds
      FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
     CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(private.accounting_opening_shares(
       p_tenant_id, p_legal_entity_id, b.native_preparation, 'processor_clearing'))
       AS o(fund_id UUID, amount BIGINT)
     WHERE EXISTS (SELECT 1 FROM pending AS p WHERE p.before)
  ), carried AS MATERIALIZED (
    -- Use Giving's account-bound identity and signed lines, including any
    -- refund or dispute. Do not infer a gift's Fund from a matching amount.
    SELECT p.id, p.due, p.net, t.contribution_id, t.parts
      FROM pending AS p
      LEFT JOIN (
        SELECT m.*
          FROM (
            SELECT pg_catalog.array_agg(k.id) AS ids FROM pending AS k
             WHERE k.before AND k.class <> 'advance'
               AND NOT EXISTS (SELECT 1 FROM opening AS o WHERE o.funds = 1)
          ) AS e
         CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(private.settlement_payout_composition(
           p_tenant_id, (p_debit).settlement_account_id, NULL, NULL, NULL, 1000000, e.ids)
           -> 'transactions') AS m(transaction_id TEXT, contribution_id UUID, parts JSONB)
         WHERE e.ids IS NOT NULL
      ) AS t ON t.transaction_id = p.id
     WHERE p.before AND p.class <> 'advance'
  ), original AS MATERIALIZED (
    SELECT g.id, g.due, o.fund_id, g.net AS amount
      FROM carried AS g CROSS JOIN opening AS o WHERE o.funds = 1
    UNION ALL
    SELECT g.id, g.due, p.fund_id, p.amount_minor
      FROM carried AS g
     CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(g.parts) AS p(fund_id UUID, amount_minor BIGINT)
     WHERE p.fund_id IS NOT NULL
       AND (SELECT pg_catalog.sum(x.amount_minor) FROM pg_catalog.jsonb_to_recordset(g.parts)
              AS x(fund_id UUID, amount_minor BIGINT) WHERE x.fund_id IS NOT NULL) = g.net
  ), awaiting AS MATERIALIZED (
    -- Reuse the same posted lines that made up held, whether they were counted in
    -- an earlier release, earlier in this one, or for the first time here.
    SELECT p.due, l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM pending AS p
      JOIN (
        SELECT k.component_id, k.posting_intent_id
          FROM private.accounting_payout_counted AS k
          JOIN private.accounting_payout_balances AS b
            ON b.tenant_id = k.tenant_id AND b.payout_intent_id = k.payout_intent_id
         WHERE k.tenant_id = p_tenant_id
           AND b.settlement_account_id = (p_debit).settlement_account_id
           AND k.payout_intent_id <> ALL (p_later_intents)
        UNION ALL
        SELECT k.component_id, k.posting_intent_id
          FROM pg_catalog.jsonb_to_recordset(p_booked -> 'earlier')
            AS k(component_id TEXT, posting_intent_id UUID)
        UNION ALL
        SELECT n.id, n.intent_id FROM new AS n
      ) AS f ON f.component_id = p.id
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posting_intent_id = f.posting_intent_id
       AND l.account_role = 'processor_clearing'
    UNION ALL
    SELECT p.due, t.fund_id, t.amount FROM pending AS p JOIN together AS t ON t.id = p.id
    UNION ALL
    SELECT o.due, o.fund_id, o.amount FROM original AS o
  ), daily AS MATERIALIZED (
    -- Work out the signed remainder twice when needed. Only a loan from
    -- before the opening can reduce the amounts checked against it.
    SELECT a.carried, a.due, a.fund_id, pg_catalog.sum(a.amount)::BIGINT AS amount
      FROM (
        SELECT FALSE AS carried, d.due, d.fund_id, d.amount FROM awaiting AS d
        UNION ALL
        SELECT TRUE, o.due, o.fund_id, o.amount FROM original AS o
      ) AS a GROUP BY a.carried, a.due, a.fund_id
  ), weights AS MATERIALIZED (
    SELECT d.carried, d.due, pg_catalog.array_agg(d.fund_id ORDER BY d.fund_id) AS funds,
           pg_catalog.array_agg(d.amount ORDER BY d.fund_id) AS amounts
      FROM daily AS d WHERE d.amount > 0 GROUP BY d.carried, d.due
  ), loans AS (
    -- Keep a short day signed. The deficit stays in its Funds until later
    -- receipts cover it. With no receipts, use the next positive day or the
    -- last positive day if all receipts came earlier.
    SELECT w.carried, w.due, pg_catalog.sum(p.net)::BIGINT AS net
      FROM pending AS p
     CROSS JOIN LATERAL (
       SELECT DISTINCT ON (k.carried) k.carried, k.due FROM weights AS k
        WHERE NOT k.carried OR p.before
        ORDER BY k.carried, (k.due < p.due), CASE WHEN k.due >= p.due THEN k.due END, k.due DESC
     ) AS w
     WHERE p.class = 'advance'
     GROUP BY w.carried, w.due
  ), remaining AS MATERIALIZED (
    SELECT a.carried, a.fund_id, pg_catalog.sum(a.amount)::BIGINT AS amount
      FROM (
        SELECT d.carried, d.fund_id, d.amount FROM daily AS d
        UNION ALL
        SELECT w.carried, w.funds[s.n], pg_catalog.sign(l.net)::BIGINT * s.part
          FROM loans AS l JOIN weights AS w ON w.due = l.due AND w.carried = l.carried
         CROSS JOIN LATERAL pg_catalog.unnest(private.split_by_weight(
           pg_catalog.abs(l.net), w.amounts)) WITH ORDINALITY AS s(part, n)
      ) AS a GROUP BY a.carried, a.fund_id
  ), excess AS (
    SELECT r.fund_id FROM remaining AS r LEFT JOIN opening AS o ON o.fund_id = r.fund_id
     WHERE r.carried AND (o.amount IS NULL OR r.amount > GREATEST(o.amount, 0))
  ), unknown AS (
    SELECT COALESCE(g.contribution_id::TEXT, g.id) AS gift, pg_catalog.sum(g.net) AS amount
      FROM carried AS g
     WHERE NOT EXISTS (SELECT 1 FROM original AS o WHERE o.id = g.id)
        OR EXISTS (SELECT 1 FROM excess AS x JOIN original AS o ON o.fund_id = x.fund_id
                    WHERE o.id = g.id)
     GROUP BY 1
  ), unready AS MATERIALIZED ($new$],
        [$old$FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id);$old$,
         $new$FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id),
         (SELECT NULLIF(pg_catalog.sum(p.net), 0)::BIGINT FROM pending AS p),
         (SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object('fund_id', r.fund_id, 'amount', r.amount)
                   ORDER BY r.fund_id) FROM remaining AS r WHERE NOT r.carried AND r.amount <> 0),
         (SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object('component_id', f.id) ORDER BY f.id COLLATE "C")
            FROM fresh AS f
           WHERE f.before AND f.class IN ('charge', 'refund', 'dispute', 'dispute_reversal', 'refund_failure')
             AND NOT EXISTS (SELECT 1 FROM taken AS t WHERE t.id = f.id)),
         (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'reason', 'opening_gift_unknown', 'gift', g.gift, 'count', 1,
                   'amount', g.amount) ORDER BY g.gift COLLATE "C")
            FROM unknown AS g);$new$]
      ]),
      ('private.accounting_payout_balance(uuid,uuid,uuid,text,date,uuid,jsonb,jsonb)', TRUE, ARRAY[
        [$old$OUT deferred jsonb)$old$,
         $new$OUT deferred jsonb, OUT unavailable bigint, OUT pending jsonb, OUT opening_movements jsonb)$new$],
        [$old$'took_all', COALESCE(p_last -> 'took_all', '[]'::JSONB),$old$,
         $new$'took_all', COALESCE(p_last -> 'took_all', '[]'::JSONB),
            'earlier', COALESCE(p_last -> 'earlier', '[]'::JSONB),$new$],
        [$old$v_window RECORD;$old$,
         $new$v_window RECORD;
  v_automatic BOOLEAN;$new$],
        [$old$SELECT p.amount, p.balance_transaction_id INTO v_amount, v_debit_id$old$,
         $new$SELECT p.amount, p.balance_transaction_id, p.automatic AND p.method = 'standard'
    INTO v_amount, v_debit_id, v_automatic$new$],
        [$old$opening := v_window.opening;$old$,
         $new$opening := v_window.opening;
    -- A debit for the entire balance is conclusive, even if a due time is later.
    unavailable := CASE WHEN v_automatic
      AND v_amount <> private.accounting_shares_total(held) + COALESCE(opening, 0)
      THEN v_window.unavailable END;
    pending := CASE WHEN unavailable IS NOT NULL THEN v_window.pending END;
    opening_movements := v_window.opening_movements;
    IF unavailable IS NOT NULL AND v_window.unknown_gifts IS NOT NULL THEN
      waits := waits || v_window.unknown_gifts;
    END IF;$new$]
      ]),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', FALSE, ARRAY[
        [$old$v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard');$old$,
         $new$v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard',
          v_balance.unavailable, v_balance.pending);$new$],
        [$old$'rule', v_split.rule) || CASE WHEN v_balance.deferred$old$,
         $new$'rule', v_split.rule) ||
          CASE WHEN v_balance.opening_movements IS NOT NULL
            THEN pg_catalog.jsonb_build_object('opening_movements', v_balance.opening_movements)
            ELSE '{}'::JSONB END ||
          CASE WHEN v_balance.unavailable IS NOT NULL
            THEN pg_catalog.jsonb_build_object('unavailable', v_balance.unavailable,
                 'pending', v_balance.pending)
            ELSE '{}'::JSONB END || CASE WHEN v_balance.deferred$new$],
        [$old$v_exact.snapshot_revision) THEN$old$,
         $new$v_exact.snapshot_revision,
             v_lasts #> ARRAY[v_step.settlement_account_id::TEXT, 'earlier']) THEN$new$],
        [$old$'counted', COALESCE($old$,
         $new$'earlier', COALESCE(
                v_lasts #> ARRAY[v_step.settlement_account_id::TEXT, 'earlier'], '[]'::JSONB)
              || v_counted || COALESCE(v_balance.opening_movements, '[]'::JSONB),
            'counted', COALESCE($new$]
      ]),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', FALSE, ARRAY[
        [$old$v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard');$old$,
         $new$v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard',
        v_balance.unavailable, v_balance.pending);$new$],
        [$old$'rule', v_split.rule) || CASE WHEN v_balance.deferred$old$,
         $new$'rule', v_split.rule) ||
        CASE WHEN v_balance.opening_movements IS NOT NULL
          THEN pg_catalog.jsonb_build_object('opening_movements', v_balance.opening_movements)
          ELSE '{}'::JSONB END ||
        CASE WHEN v_balance.unavailable IS NOT NULL
            THEN pg_catalog.jsonb_build_object('unavailable', v_balance.unavailable,
                 'pending', v_balance.pending)
            ELSE '{}'::JSONB END || CASE WHEN v_balance.deferred$new$],
        [$old$AND v_detail.waits = '[]'::JSONB$old$,
         $new$AND v_detail.waits = '[]'::JSONB
        AND NOT private.accounting_payout_goes_by_balance(
          (p_intent).settlement_account_id, (p_intent).payout_id, 'exact',
          (p_intent).snapshot_revision)$new$]
      ]),
      ('private.accounting_payout_balance_holds(private.accounting_posting_intents,bigint,boolean)', FALSE, ARRAY[
        [$old$t.balance -> 'held', p_amount, p_everything) AS s)$old$,
         $new$t.balance -> 'held', p_amount, p_everything,
            (t.balance ->> 'unavailable')::BIGINT, t.balance -> 'pending') AS s)$new$],
        [$old$THEN t.balance IS NULL AND NOT EXISTS (SELECT 1 FROM own)$old$,
         $new$THEN t.balance IS NULL AND NOT EXISTS (SELECT 1 FROM own)
      AND ((p_intent).snapshot_revision IS NULL OR NOT private.accounting_payout_goes_by_balance(
            (p_intent).settlement_account_id, (p_intent).payout_id, 'exact',
            (p_intent).snapshot_revision))$new$]
      ]),
      ('private.accounting_payout_goes_by_balance(uuid,text,text,integer)', FALSE, ARRAY[
        [$old$  SELECT CASE p_state
    WHEN 'not_attributable' THEN TRUE
    WHEN 'differs' THEN EXISTS (
      SELECT 1
        FROM private.settlement_snapshot_members AS m
        JOIN private.processor_payouts AS p
          ON p.settlement_account_id = m.settlement_account_id
         AND p.balance_transaction_id = m.component_id
         AND p.payout_id <> m.payout_id
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND NOT private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status))
    WHEN 'exact' THEN (
      SELECT pg_catalog.sum(c.net) <> 0
        FROM private.settlement_snapshot_members AS m
        JOIN private.settlement_components AS c
          ON c.settlement_account_id = m.settlement_account_id
         AND c.component_id = m.component_id
         AND c.revision = m.component_revision
       WHERE m.settlement_account_id = p_account_id
         AND m.payout_id = p_payout_id
         AND m.snapshot_revision = p_snapshot_revision
         AND c.reporting_category IN ('advance', 'advance_funding')) IS TRUE
    ELSE FALSE END;$old$,
         $new$  SELECT private.accounting_payout_goes_by_balance(
    p_account_id, p_payout_id, p_state, p_snapshot_revision, '[]'::JSONB);$new$]
      ])
      ) AS v(target, new_result, fragments)
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);
    FOREACH fragment SLICE 1 IN ARRAY change.fragments LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, fragment[1], ''))
         <> pg_catalog.length(fragment[1]) THEN
        RAISE EXCEPTION 'Unexpected text of %: %', change.target, fragment[1];
      END IF;
      v_definition := pg_catalog.replace(v_definition, fragment[1], fragment[2]);
    END LOOP;

    IF change.new_result THEN
      v_comment := pg_catalog.obj_description(change.target::REGPROCEDURE, 'pg_proc');
      EXECUTE 'DROP FUNCTION ' || change.target;
      EXECUTE v_definition;
      EXECUTE 'REVOKE ALL ON FUNCTION ' || change.target || ' FROM PUBLIC, anon, authenticated, service_role';
      EXECUTE 'GRANT EXECUTE ON FUNCTION ' || change.target || ' TO tenant_guard';
      EXECUTE pg_catalog.format('COMMENT ON FUNCTION %s IS %L', change.target, v_comment);
    ELSE
      EXECUTE v_definition;
    END IF;
  END LOOP;
END;
$patch$;

NOTIFY pgrst, 'reload schema';
COMMIT;
