-- LOCK-REVIEWED: issue=AL-3702 Only the text of functions changes. No table is touched and no row is read by the file itself.
-- AL-3702 for books in Asym (native fund accounting): what the payment processor keeps for a
-- payout is a cost like every other (after #1099 and 20270357366843).
--
-- 1. private.settlement_costs_at calls a fee on the movement of a payout, or of its return, a
--    cost, with the fee's parts checked as for a payment. Until now it was a contradiction
--    (transfer_conflict) that no release could book and that kept the payout waiting for good.
--    The processor's documentation doesn't settle whether the fee of an instant payout comes on
--    the payout's movement or as a movement of its own that names the payout, so both are read.
--    What another kind of movement says of a payout stays a contradiction.
-- 2. The return of a payout is booked with the payout's amount, whatever its movement cost. The
--    cost is released with the other costs.
-- 3. When the provider takes such a fee back whole, nothing is left on the movement but the
--    money that moved. The end of the month says what the books still have of it, as for every
--    cost that became nothing.
--
-- A payout with a list whose own movement has a fee still doesn't match its list
-- (debit_differs): what the processor would mean by it isn't known. It waits.
--
-- A payout that is shared by what each Fund had already waits for the cost of its own movement
-- (private.accounting_payout_window), and private.accounting_costs_open already offers it. So
-- nothing else changes.
--
-- Locks. None but those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops with P0001 (Unexpected
-- text of ...) and changes nothing. Whether the file has committed:
-- SELECT pg_get_functiondef('private.settlement_costs_at(uuid,uuid,text[],integer[])'::regprocedure) LIKE '%on the movement of the payout%';
-- Down: rollback_20270357366893_al3702_payout_own_costs.sql, which refuses while the books hold
-- the cost of a payout.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The functions below change in the named places only, so whatever else their text says stays.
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
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$        SELECT c.amount, c.fee INTO v_back
$old$,
       $new$        SELECT c.amount INTO v_back
$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $old$          WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
          WHEN v_arrived.retired$old$,
       $new$          WHEN v_back.amount <> v_step.amount THEN 'amount_differs'
          WHEN v_arrived.retired$new$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 1,
       $old$        AND (v_payout.amount, 0::BIGINT) = (
          SELECT c.amount, c.fee FROM private.settlement_components AS c
$old$,
       $new$        AND v_payout.amount = (
          SELECT c.amount FROM private.settlement_components AS c
$new$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
       $old$    SELECT t.transaction_id AS id, t.class, t.currency, t.amount_minor AS amount,
           t.fee_minor AS fee, t.net_minor AS net, t.contribution_id, t.reason AS doubt,
           (t.created_at AT TIME ZONE (SELECT z.name FROM zone AS z))::DATE < p_opening_date
             AS early,
           c.source_id, c.payment_intent_id
      FROM pg_catalog.jsonb_to_recordset(private.settlement_payout_composition(
             p_tenant_id, p_account_id, p_payout_id, p_snapshot_revision, NULL, 1000000,
             p_component_ids)
               -> 'transactions') AS t(
             transaction_id TEXT, created_at TIMESTAMPTZ, class TEXT, currency TEXT,
             amount_minor BIGINT, fee_minor BIGINT, net_minor BIGINT, contribution_id UUID,
             reason TEXT)
$old$,
       $new$    SELECT t.transaction_id AS id, COALESCE(t.class, v.class) AS class, t.currency, t.amount_minor AS amount,
           t.fee_minor AS fee, t.net_minor AS net, t.contribution_id,
           CASE WHEN v.class IS NULL THEN t.reason END AS doubt,
           (t.created_at AT TIME ZONE (SELECT z.name FROM zone AS z))::DATE < p_opening_date
             AS early,
           c.source_id, c.payment_intent_id
      FROM pg_catalog.jsonb_to_recordset(private.settlement_payout_composition(
             p_tenant_id, p_account_id, p_payout_id, p_snapshot_revision, NULL, 1000000,
             p_component_ids)
               -> 'transactions') AS t(
             transaction_id TEXT, created_at TIMESTAMPTZ, class TEXT, currency TEXT,
             amount_minor BIGINT, fee_minor BIGINT, net_minor BIGINT, contribution_id UUID,
             reason TEXT, type TEXT, reporting_category TEXT)
     -- Giving shows a returned payout with a fee as unclassified. In the books the fee is a cost
     -- like every other. A return stays held while no payout names it as its own, or while two
     -- readings of the balance disagree about it.
     CROSS JOIN LATERAL (
       SELECT CASE WHEN t.class IS NULL
                AND private.settlement_component_class(t.type, t.reporting_category)
                  = 'payout_reversal'
                AND ((SELECT private.settlement_debit_ids(p_account_id)) ->> t.transaction_id)
                  = 'return'
              THEN 'payout_reversal' END AS class
     ) AS v
$new$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $old$                                 'amount', CASE WHEN o.state IN ('cost', 'no_cost')
                                   THEN COALESCE(o.cost_minor, 0) - s.booked END,
                                 'currency', o.currency, 'state', COALESCE(s.state, o.state))
$old$,
       $new$                                 'amount', CASE WHEN o.state IN ('cost', 'no_cost', 'transfer')
                                   THEN COALESCE(o.cost_minor, 0) - s.booked END,
                                 'currency', o.currency, 'state', COALESCE(s.state, CASE o.state
                                   WHEN 'transfer' THEN 'no_cost' ELSE o.state END))
$new$),
      ('private.settlement_costs_at(uuid,uuid,text[],integer[])', 1,
       $old$             WHEN f.class IN ('payout', 'payout_reversal') THEN
               CASE WHEN f.fee = 0 AND f.fee_parts = '[]'::JSONB THEN 'transfer'
                    ELSE 'transfer_conflict' END
             WHEN f.transfer_claim IS NOT NULL OR f.source_kind = 'payout' THEN 'transfer_conflict'
$old$,
       $new$             WHEN f.class IN ('payout', 'payout_reversal') AND f.fee = 0
               AND f.fee_parts = '[]'::JSONB THEN 'transfer'
             -- What the processor keeps for a payout is a cost, on the movement of the payout
             -- or as a movement of its own. Nothing else can be a payout or belong to one.
             WHEN f.transfer_claim IS NOT NULL AND f.class NOT IN ('payout', 'payout_reversal')
               OR f.source_kind = 'payout' AND f.class NOT IN (
                 'payout', 'payout_reversal', 'provider_fee', 'tax') THEN 'transfer_conflict'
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

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

COMMIT;
