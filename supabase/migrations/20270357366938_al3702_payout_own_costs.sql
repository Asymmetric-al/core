-- AL-3702. Apply the rule already in 893 to a payout that Finance settled by hand.
-- A return moves the amount of the payout. Its cost is booked separately.
-- Recovery. A failed transaction leaves no change. After a commit, running again fails
-- when the previous comparison is absent. Before recording a missing ledger row, check
-- that this query returns true for the manual candidate.
-- SELECT pg_get_functiondef('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)'::regprocedure)
--   LIKE '%WHEN v_back.amount <> v_step.amount THEN ''amount_differs''%';
-- Undo before 776 with rollback_20270357366938_al3702_payout_own_costs.sql.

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
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 3,
       $old$            WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
            ELSE v_bank.problem END;
$old$,
       $new$            WHEN v_back.amount <> v_step.amount THEN 'amount_differs'
            ELSE v_bank.problem END;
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
