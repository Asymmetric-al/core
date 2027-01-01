-- Rollback of 20270357366896_al3702_instant_payouts.sql. Operator use only, after rolling
-- back the application and before undoing 895. Refuse if a release needs the new rule.
-- Unexpected function text or a lock timeout aborts the entire transaction.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM private.accounting_posting_intents AS i
     WHERE i.source_event = 'payout_left'
       AND i.intent_content::JSONB #> '{payout,balance,unavailable}' IS NOT NULL) THEN
    RAISE EXCEPTION 'a payout left money unavailable; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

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
        [$old$ELSE l.declared_return AND k.class IS DISTINCT FROM 'advance' END AS conflict$old$,
         $new$ELSE l.declared_return END AS conflict$new$]
      ]),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', TRUE, ARRAY[
        [$old$OUT later_change bigint, OUT unavailable bigint)$old$,
         $new$OUT later_change bigint)$new$],
        [$old$n.net, n.created_at, n.recorded_at, n.revised, n.available_on,$old$,
         $new$n.net, n.created_at, n.recorded_at, n.revised,$new$],
        [$old$t.net, t.revised, t.early, t.available, t.available_on,$old$,
         $new$t.net, t.revised, t.early, t.available,$new$],
        [$old$FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id),
         -- An instant payout can count a gift early. Until the gift is due the processor
         -- holds back its net less the loan it takes back then. Reversals have opposite signs.
         -- Count only movements in the balance. If a second pass includes new gifts due later,
         -- leave their net out too. A payout is gone at once.
         (SELECT NULLIF(pg_catalog.sum(n.net), 0)::BIGINT
            FROM known AS n
           WHERE (n.seen OR n.available) AND n.class <> 'payout'
             AND n.available_on > (p_debit).provider_created_at
             AND EXISTS (
               SELECT 1 FROM private.processor_payouts AS q
                WHERE q.settlement_account_id = (p_debit).settlement_account_id
                  AND q.method = 'instant'
                  AND q.balance_transaction_id IN (
                    SELECT k.id FROM known AS k WHERE k.class = 'payout')));$old$,
         $new$FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id);$new$]
      ]),
      ('private.accounting_payout_balance(uuid,uuid,uuid,text,date,uuid,jsonb,jsonb)', TRUE, ARRAY[
        [$old$OUT deferred jsonb, OUT unavailable bigint)$old$,
         $new$OUT deferred jsonb)$new$],
        [$old$v_window RECORD;
  v_automatic BOOLEAN;$old$,
         $new$v_window RECORD;$new$],
        [$old$SELECT p.amount, p.balance_transaction_id, p.automatic AND p.method = 'standard'
    INTO v_amount, v_debit_id, v_automatic$old$,
         $new$SELECT p.amount, p.balance_transaction_id INTO v_amount, v_debit_id$new$],
        [$old$opening := v_window.opening;
    unavailable := CASE WHEN v_automatic THEN v_window.unavailable END;$old$,
         $new$opening := v_window.opening;$new$]
      ]),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', FALSE, ARRAY[
        [$old$v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard',
          v_balance.unavailable);$old$,
         $new$v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard');$new$],
        [$old$'rule', v_split.rule) ||
          CASE WHEN v_balance.unavailable IS NOT NULL
            THEN pg_catalog.jsonb_build_object('unavailable', v_balance.unavailable)
            ELSE '{}'::JSONB END || CASE WHEN v_balance.deferred$old$,
         $new$'rule', v_split.rule) || CASE WHEN v_balance.deferred$new$]
      ]),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', FALSE, ARRAY[
        [$old$v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard',
        v_balance.unavailable);$old$,
         $new$v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard');$new$],
        [$old$'rule', v_split.rule) ||
        CASE WHEN v_balance.unavailable IS NOT NULL
            THEN pg_catalog.jsonb_build_object('unavailable', v_balance.unavailable)
            ELSE '{}'::JSONB END || CASE WHEN v_balance.deferred$old$,
         $new$'rule', v_split.rule) || CASE WHEN v_balance.deferred$new$]
      ]),
      ('private.accounting_payout_balance_holds(private.accounting_posting_intents,bigint,boolean)', FALSE, ARRAY[
        [$old$t.balance -> 'held', p_amount, p_everything,
            (t.balance ->> 'unavailable')::BIGINT) AS s)$old$,
         $new$t.balance -> 'held', p_amount, p_everything) AS s)$new$]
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

DROP FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT);
DROP DOMAIN private.undo_20270357366896_before_20270357366895;

NOTIFY pgrst, 'reload schema';
COMMIT;
