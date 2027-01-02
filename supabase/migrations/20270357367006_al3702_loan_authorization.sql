-- LOCK-REVIEWED: issue=AL-3702 The dynamic statements only replace function definitions. The nullable column on the loan register needs no scan or rewrite.
-- AL-3702. A claim can replace only the donor cash approved for that advance.
-- The preview and the sealed entry use the same rule under the books lock. Old
-- advances and opening balances have no such proof. No balances are stored.
-- Locks. Adding a nullable column takes ACCESS EXCLUSIVE without a table scan.
-- Recovery. Retry a failed transaction unchanged. A second run after commit
-- stops at ADD COLUMN (42701). Check whether this file has committed with
-- SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'private.accounting_fund_loans'::regclass AND attname = 'approved_restricted_amount' AND NOT attisdropped);
-- Down: rollback_20270357367006_al3702_loan_authorization.sql before any new advance.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.accounting_fund_loans ADD COLUMN approved_restricted_amount BIGINT;
COMMENT ON COLUMN private.accounting_fund_loans.approved_restricted_amount IS
  'Highest donor cents authorized for this advance, including an explicit zero. NULL gives no cover (AL-3702).';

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
      -- The caller checked the preview and required approvals under the exclusive
      -- books lock. The advance is not in the ledger yet. The caller cannot
      -- supply a separate figure for its restricted share.
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 1,
       $old$authorized_by_assignment_id, authorized_at, command_id$old$,
       $new$authorized_by_assignment_id, authorized_at, command_id, approved_restricted_amount$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 2,
       $old$v_entry.posted_by_assignment_id, v_entry.posted_at, p_command_id$old$,
       $new$v_entry.posted_by_assignment_id, v_entry.posted_at, p_command_id,
      private.native_loan_restricted(v_entry, p_lines)$new$),
      -- A change to the authorization must also break the sealed entry at
      -- commit or on restore. Legacy entries retain their exact bytes.
      ('private.native_entry_content(private.accounting_entries,jsonb)', 1,
       $old$  ))::TEXT;$old$,
       $new$  ) || CASE WHEN (p_entry).id = (p_entry).loan_id THEN COALESCE((
    SELECT pg_catalog.jsonb_build_object(
             'format', 'native_entry.v7', 'restricted_amount', a.approved_restricted_amount)
      FROM private.accounting_fund_loans AS a
     WHERE a.tenant_id = (p_entry).tenant_id AND a.legal_entity_id = (p_entry).legal_entity_id
       AND a.native_preparation = (p_entry).native_preparation AND a.id = (p_entry).id
       AND a.approved_restricted_amount IS NOT NULL
  ), '{}'::JSONB) ELSE '{}'::JSONB END)::TEXT;$new$),
      ('private.native_fund_loan_holds(private.accounting_fund_loans)', 1,
       $old$       AND e.id = (p_loan).id AND e.loan_id = (p_loan).id
  ) ELSE NOT EXISTS ($old$,
       $new$       AND e.id = (p_loan).id AND e.loan_id = (p_loan).id
       AND COALESCE((p_loan).approved_restricted_amount, 0) BETWEEN 0 AND e.amount / 2
  ) ELSE (p_loan).approved_restricted_amount IS NULL AND NOT EXISTS ($new$),
      ('private.native_fund_cash(private.accounting_entries,uuid,text)', 1,
       $old$    SELECT (p_entry).entry_date, 'cash', 0, 0$old$,
       $new$    -- Track the approved part separately for each loan in the existing daily
    -- windows. Repayments consume this part first. Keep negative remainders
    -- until after summing so an exact reversal cannot restore too much.
    SELECT e.entry_date, 'loan_consent:' || e.loan_id::TEXT,
           CASE WHEN e.id = e.loan_id THEN COALESCE(a.approved_restricted_amount, 0)
                ELSE COALESCE(l.debit_amount, -l.credit_amount) END, 0
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      LEFT JOIN private.accounting_fund_loans AS a
        ON a.tenant_id = e.tenant_id AND a.legal_entity_id = e.legal_entity_id
       AND a.native_preparation = e.native_preparation AND a.id = e.id
       AND a.lender_id = p_fund_id AND a.opening_amount IS NULL
     WHERE e.tenant_id = (p_entry).tenant_id AND e.legal_entity_id = (p_entry).legal_entity_id
       AND e.native_preparation = (p_entry).native_preparation
       AND l.fund_id = p_fund_id AND l.account_role = 'due_from_other_funds'
    UNION ALL
    -- Reversing a repayment sends cash back out. Test with that loan's
    -- claim reinstated from this date, leaving the bank debit to the caller.
    SELECT (p_entry).entry_date, 'loan_consent:' || (p_entry).loan_id::TEXT, (p_entry).amount / 2, 0
     WHERE (p_entry).correction = 'reversal' AND (p_entry).corrects_entry_id <> (p_entry).loan_id
    UNION ALL
    SELECT (p_entry).entry_date, 'cash', 0, 0$new$),
      ('private.native_fund_cash(private.accounting_entries,uuid,text)', 2,
       $old$OVER days AS claims,$old$,
       $new$OVER days AS claims,
           pg_catalog.sum(CASE WHEN pg_catalog.starts_with(s.need, 'loan_consent:') THEN s.delta ELSE 0 END)
             OVER days AS consent,
           CASE WHEN (p_entry).correction = 'reversal' AND (p_entry).corrects_entry_id <> (p_entry).loan_id
                THEN (p_entry).amount / 2 ELSE 0 END AS reinstated,$new$),
      -- The only claims here are loans. Use the lender's own money first,
      -- then at most the donor amount still authorized on each advance.
      ('private.native_fund_cash(private.accounting_entries,uuid,text)', 3,
       $old$GREATEST(0, t.claims - GREATEST(0, t.own))$old$,
       $new$LEAST(
             GREATEST(0, t.claims + t.reinstated - GREATEST(0, t.own)),
             t.consent)$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 1,
       $old$CASE WHEN v_moved.outgoing = 'due_from_other_funds' THEN 0 ELSE d.restricted END$old$,
       $new$CASE WHEN v_moved.outgoing = 'due_from_other_funds' AND p_entry.correction IS NULL
                  THEN 0 ELSE d.restricted END$new$)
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
