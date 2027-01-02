-- Rollback of 20270357366938_al3702_payout_own_costs.sql. Operator use only; the migration
-- runner never applies it. The previous check could not book manual returns with a cost.
BEGIN;
SET LOCAL lock_timeout = '5s';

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
     WHERE i.payout_by_hand AND i.source_event = 'payout_returned' AND c.fee <> 0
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
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 1,
       $new$            WHEN v_back.amount <> v_step.amount THEN 'amount_differs'
            ELSE v_bank.problem END;
$new$,
       $old$            WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
            ELSE v_bank.problem END;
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
