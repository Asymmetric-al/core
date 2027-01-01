-- Rollback of 20270357366863_al3702_payout_own_costs.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while the books hold the cost of a payout, or the return of one that cost something: nothing
-- would be left that calls it a cost. The functions get their older text back in the named
-- places.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regclass('private.accounting_closes') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366864 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.accounting_posting_intents AS i
      LEFT JOIN private.processor_payouts AS p
        ON i.source_event = 'payout_returned'
       AND p.settlement_account_id = i.settlement_account_id
       AND p.payout_id = i.payout_id
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = i.settlement_account_id
       AND c.component_id IN (i.component_id, p.failure_balance_transaction_id)
     WHERE c.source_kind = 'payout' AND c.component_id = i.component_id
        OR c.fee <> 0 AND private.settlement_component_class(c.type, c.reporting_category)
             IN ('payout', 'payout_reversal')
  ) THEN
    RAISE EXCEPTION 'the books hold the cost of a payout; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts
      FROM (VALUES
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $new$          WHEN v_back.amount <> v_step.amount THEN 'amount_differs'
          WHEN v_arrived.retired$new$,
       $old$          WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
          WHEN v_arrived.retired$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 3,
       $new$        SELECT c.amount INTO v_back
$new$,
       $old$        SELECT c.amount, c.fee INTO v_back
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 1,
       $new$        AND v_payout.amount = (
          SELECT c.amount FROM private.settlement_components AS c
$new$,
       $old$        AND (v_payout.amount, 0::BIGINT) = (
          SELECT c.amount, c.fee FROM private.settlement_components AS c
$old$),
      ('private.settlement_costs_at(uuid,uuid,text[],integer[])', 1,
       $new$             WHEN f.class IN ('payout', 'payout_reversal') AND f.fee = 0
               AND f.fee_parts = '[]'::JSONB THEN 'transfer'
             -- What the processor keeps for a payout is a cost, on the movement of the payout
             -- or as a movement of its own. Nothing else can be a payout or belong to one.
             WHEN f.transfer_claim IS NOT NULL AND f.class NOT IN ('payout', 'payout_reversal')
               OR f.source_kind = 'payout' AND f.class NOT IN (
                 'payout', 'payout_reversal', 'provider_fee', 'tax') THEN 'transfer_conflict'
$new$,
       $old$             WHEN f.class IN ('payout', 'payout_reversal') THEN
               CASE WHEN f.fee = 0 AND f.fee_parts = '[]'::JSONB THEN 'transfer'
                    ELSE 'transfer_conflict' END
             WHEN f.transfer_claim IS NOT NULL OR f.source_kind = 'payout' THEN 'transfer_conflict'
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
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
$new$,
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
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $new$                                 'amount', CASE WHEN o.state IN ('cost', 'no_cost', 'transfer')
                                   THEN COALESCE(o.cost_minor, 0) - s.booked END,
                                 'currency', o.currency, 'state', COALESCE(s.state, CASE o.state
                                   WHEN 'transfer' THEN 'no_cost' ELSE o.state END))
$new$,
       $old$                                 'amount', CASE WHEN o.state IN ('cost', 'no_cost')
                                   THEN COALESCE(o.cost_minor, 0) - s.booked END,
                                 'currency', o.currency, 'state', COALESCE(s.state, o.state))
$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.new_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.new_texts[v_place], ''))
         <> pg_catalog.length(change.new_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.new_texts[v_place], change.old_texts[v_place]);
    END LOOP;

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

COMMIT;
