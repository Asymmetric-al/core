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
-- SELECT to_regprocedure('private.accounting_balance_shares(jsonb,bigint,boolean,bigint)');
-- A second run fails on the existing domain (42710). Undo before 895 with
-- rollback_20270357366896_al3702_instant_payouts.sql. After using the new rule repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- 895 already has its undo. Its DROP TABLE must refuse while this migration stands.
-- This dependency on the row type holds no data and gives no access to the table.
CREATE DOMAIN private.undo_20270357366896_before_20270357366895 AS private.bank_evidence_exceptions;
REVOKE ALL ON DOMAIN private.undo_20270357366896_before_20270357366895 FROM PUBLIC;

-- Use the same test on review, on release and when checking the stored text after a restore.
-- With nothing left out the three-argument rule, including its full-balance check, stands.
CREATE FUNCTION private.accounting_balance_shares(
  p_held JSONB, p_amount BIGINT, p_automatic BOOLEAN, p_unavailable BIGINT,
  OUT shares JSONB, OUT rule TEXT)
RETURNS RECORD
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT s.shares, s.rule
    FROM private.accounting_balance_shares(
      p_held, p_amount, p_automatic AND p_unavailable IS NULL) AS s
   WHERE p_unavailable IS NULL OR (
     p_automatic AND p_unavailable > 0
     AND p_amount = private.accounting_shares_total(p_held) - p_unavailable);
$$;
REVOKE ALL ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_balance_shares(JSONB, BIGINT, BOOLEAN, BIGINT) IS
  'How each Fund shares a payout. An automatic one takes exactly what was available (AL-3702).';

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
         $new$OUT later_change bigint, OUT unavailable bigint)$new$],
        [$old$n.net, n.created_at, n.recorded_at, n.revised,$old$,
         $new$n.net, n.created_at, n.recorded_at, n.revised, n.available_on,$new$],
        [$old$t.net, t.revised, t.early, t.available,$old$,
         $new$t.net, t.revised, t.early, t.available, t.available_on,$new$],
        [$old$FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id);$old$,
         $new$FROM revised AS r LEFT JOIN owed AS o ON o.id = r.id),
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
                    SELECT k.id FROM known AS k WHERE k.class = 'payout')));$new$]
      ]),
      ('private.accounting_payout_balance(uuid,uuid,uuid,text,date,uuid,jsonb,jsonb)', TRUE, ARRAY[
        [$old$OUT deferred jsonb)$old$,
         $new$OUT deferred jsonb, OUT unavailable bigint)$new$],
        [$old$v_window RECORD;$old$,
         $new$v_window RECORD;
  v_automatic BOOLEAN;$new$],
        [$old$SELECT p.amount, p.balance_transaction_id INTO v_amount, v_debit_id$old$,
         $new$SELECT p.amount, p.balance_transaction_id, p.automatic AND p.method = 'standard'
    INTO v_amount, v_debit_id, v_automatic$new$],
        [$old$opening := v_window.opening;$old$,
         $new$opening := v_window.opening;
    unavailable := CASE WHEN v_automatic THEN v_window.unavailable END;$new$]
      ]),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', FALSE, ARRAY[
        [$old$v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard');$old$,
         $new$v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard',
          v_balance.unavailable);$new$],
        [$old$'rule', v_split.rule) || CASE WHEN v_balance.deferred$old$,
         $new$'rule', v_split.rule) ||
          CASE WHEN v_balance.unavailable IS NOT NULL
            THEN pg_catalog.jsonb_build_object('unavailable', v_balance.unavailable)
            ELSE '{}'::JSONB END || CASE WHEN v_balance.deferred$new$]
      ]),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', FALSE, ARRAY[
        [$old$v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard');$old$,
         $new$v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard',
        v_balance.unavailable);$new$],
        [$old$'rule', v_split.rule) || CASE WHEN v_balance.deferred$old$,
         $new$'rule', v_split.rule) ||
        CASE WHEN v_balance.unavailable IS NOT NULL
            THEN pg_catalog.jsonb_build_object('unavailable', v_balance.unavailable)
            ELSE '{}'::JSONB END || CASE WHEN v_balance.deferred$new$]
      ]),
      ('private.accounting_payout_balance_holds(private.accounting_posting_intents,bigint,boolean)', FALSE, ARRAY[
        [$old$t.balance -> 'held', p_amount, p_everything) AS s)$old$,
         $new$t.balance -> 'held', p_amount, p_everything,
            (t.balance ->> 'unavailable')::BIGINT) AS s)$new$]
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
