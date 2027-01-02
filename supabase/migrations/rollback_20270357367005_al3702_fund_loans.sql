-- AL-3702. A loan may still be in an opening or in the history of a closed year.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_fund_loans) THEN
    RAISE EXCEPTION 'accounting_fund_loans_exist' USING ERRCODE = '23514';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DROP FUNCTION public.read_fund_loans(UUID, UUID);
DROP FUNCTION public.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_fund_loans(UUID, UUID);
DROP FUNCTION tenant_guard.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID);
RESET ROLE;
DROP TRIGGER accounting_fund_loans_complete ON private.accounting_fund_loans;
DROP FUNCTION private.accounting_fund_loan_complete();
DROP FUNCTION private.native_fund_loan_holds(private.accounting_fund_loans);
DROP FUNCTION private.native_unpaired_loans(UUID, UUID, BIGINT);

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
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 1,
       $old$    -- A Fund has to find all its borrowers and lenders among the other Funds.
    SELECT 2, NULL, 4, 'fund_loans_unmatchable', l.fund_id, NULL, NULL
      FROM line AS l
     WHERE l.account_role IN ('due_from_other_funds', 'due_to_other_funds')
       AND l.fund_id IS NOT NULL
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(pg_catalog.abs(l.balance)) > (
      SELECT pg_catalog.sum(b.balance) FILTER (WHERE b.account_role = 'due_from_other_funds')
        FROM line AS b
       WHERE b.account_role IN ('due_from_other_funds', 'due_to_other_funds')
      HAVING pg_catalog.sum(b.balance) = 0 AND pg_catalog.bool_and(
        CASE b.account_role WHEN 'due_from_other_funds' THEN b.balance >= 0 ELSE b.balance <= 0 END))
    UNION ALL
    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'$old$,
       $new$    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 2,
       $old$             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)
               OR (c.account_role = 'due_from_other_funds' AND c.balance < 0)
               OR (c.account_role = 'due_to_other_funds' AND c.balance > 0)$old$,
       $new$             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 3,
       $old$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
             WHEN c.account_role IN ('due_from_other_funds', 'due_to_other_funds')
               AND (c.fund_kind <> 'missionary') IS NOT TRUE THEN 'fund_unknown'$old$,
       $new$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'$new$),
      ('private.native_transfer_entry_holds(private.accounting_entries)', 4,
       $old$                 AND l.fund_id = o.fund_id) = 1
             AND pg_catalog.count(*) FILTER (
               WHERE l.account_role = 'bank' AND l.debit_amount = o.debit_amount
                 AND l.fund_id <> o.fund_id) = 1$old$,
       $new$                 AND l.fund_id = o.fund_id) = 1$new$),
      ('private.native_book_guards()', 5,
       $old$    ('accounting_entries', 'foreign_key', 'accounting_entries_loan_fk', NULL),
    ('accounting_fund_loans', 'trigger', 'accounting_fund_loans_complete', 'accounting_fund_loan_complete'),
    ('accounting_fund_loans', 'trigger', 'accounting_fund_loans_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_fund_loans', 'trigger', 'accounting_fund_loans_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_fund_loans', 'trigger', 'accounting_fund_loans_wait_for_check', 'accounting_books_wait_for_check'),
    ('accounting_fund_loans', 'foreign_key', 'accounting_fund_loans_tenant_id_fkey', NULL),
    ('accounting_fund_loans', 'foreign_key', 'accounting_fund_loans_books_fk', NULL),
    ('accounting_fund_loans', 'foreign_key', 'accounting_fund_loans_lender_fk', NULL),
    ('accounting_fund_loans', 'foreign_key', 'accounting_fund_loans_borrower_fk', NULL),
    ('accounting_fund_loans', 'unique_key', 'accounting_fund_loans_command_key', NULL),
    ('accounting_fund_loans', 'unique_key', 'accounting_fund_loans_pkey', NULL),
    ('accounting_entries', 'foreign_key', 'accounting_entries_books_fk', NULL),$old$,
       $new$    ('accounting_entries', 'foreign_key', 'accounting_entries_books_fk', NULL),$new$),
      ('private.native_book_faults(uuid,uuid,bigint)', 6,
       $old$  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fault', 'source_differs', 'entry_id', a.id) ORDER BY a.id), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_fund_loans AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
     AND a.native_preparation = p_native_preparation AND private.native_fund_loan_holds(a) IS NOT TRUE;
  faults := faults || v_found;

  SELECT p.period_start INTO v_month$old$,
       $new$  SELECT p.period_start INTO v_month$new$),
      ('private.native_transfer_entry_holds(private.accounting_entries)', 7,
       $old$AND (o.origin <> 'fund_transfer' OR o.loan_id IS NOT NULL))$old$,
       $new$AND o.origin <> 'fund_transfer')$new$),
      ('private.native_transfer_entry_holds(private.accounting_entries)', 8,
       $old$    WHEN (p_entry).loan_id IS NOT NULL THEN EXISTS (
      SELECT 1
        FROM private.accounting_fund_loans AS a
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = a.tenant_id AND l.entry_id = (p_entry).id
       CROSS JOIN LATERAL (
         SELECT CASE WHEN (p_entry).correction IS NULL THEN (p_entry).id = a.id
                     ELSE (p_entry).corrects_entry_id <> a.id END AS lending,
                (p_entry).amount / 2 AS amount
       ) AS m
       WHERE a.tenant_id = (p_entry).tenant_id AND a.legal_entity_id = (p_entry).legal_entity_id
         AND a.native_preparation = (p_entry).native_preparation AND a.id = (p_entry).loan_id
         AND ((p_entry).id <> a.id OR (
           a.opening_amount IS NULL AND (p_entry).correction IS NULL
           AND (a.authorized_by, a.authorized_by_assignment_id, a.authorized_at, a.reason, a.command_id)
             = ((p_entry).posted_by, (p_entry).posted_by_assignment_id, (p_entry).posted_at,
                (p_entry).reason, (p_entry).command_id)))
         AND ((p_entry).correction IS NULL OR (p_entry).correction = 'reversal' AND EXISTS (
           SELECT 1 FROM private.accounting_entries AS o
            WHERE o.tenant_id = a.tenant_id AND o.id = (p_entry).corrects_entry_id
              AND o.loan_id = a.id AND o.correction IS NULL))
       GROUP BY a.lender_id, a.borrower_id, m.lending, m.amount
      HAVING pg_catalog.count(*) = 4
         AND pg_catalog.count(DISTINCT l.account_id) FILTER (WHERE l.account_role = 'bank') = 1
         AND pg_catalog.count(*) FILTER (WHERE l.account_role = 'bank' AND l.fund_id = a.lender_id
              AND CASE WHEN m.lending THEN l.credit_amount ELSE l.debit_amount END = m.amount) = 1
         AND pg_catalog.count(*) FILTER (WHERE l.account_role = 'bank' AND l.fund_id = a.borrower_id
              AND CASE WHEN m.lending THEN l.debit_amount ELSE l.credit_amount END = m.amount) = 1
         AND pg_catalog.count(*) FILTER (WHERE l.account_role = 'due_from_other_funds'
              AND l.fund_id = a.lender_id
              AND CASE WHEN m.lending THEN l.debit_amount ELSE l.credit_amount END = m.amount) = 1
         AND pg_catalog.count(*) FILTER (WHERE l.account_role = 'due_to_other_funds'
              AND l.fund_id = a.borrower_id
              AND CASE WHEN m.lending THEN l.credit_amount ELSE l.debit_amount END = m.amount) = 1)
    WHEN (p_entry).correction IS NOT NULL THEN$old$,
       $new$    WHEN (p_entry).correction IS NOT NULL THEN$new$),
      ('tenant_guard.preview_fund_transfer(uuid,uuid,jsonb)', 9,
       $old$  ) || CASE WHEN p_transfer ->> 'act' = 'loan' AND v_check.refusals = '[]'::JSONB THEN
    pg_catalog.jsonb_build_object(
      'restricted_amount', private.native_loan_restricted(v_check.entry, v_check.lines))
    ELSE '{}'::JSONB END
    || private.native_entry_shown$old$,
       $new$  ) || private.native_entry_shown$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 10,
       $old$ || CASE WHEN p_origin = 'fund_transfer' AND entry.correction IS NULL
         AND refusals = '[]'::JSONB AND lines #>> '{0,account_role}' = 'due_from_other_funds'
       THEN pg_catalog.jsonb_build_object(
         'restricted_amount', private.native_loan_restricted(entry, lines))
       ELSE '{}'::JSONB END
    || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object($old$,
       $new$ || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object($new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 11,
       $old$  SELECT pg_catalog.min(d.cash - d.held
           - CASE WHEN v_moved.outgoing = 'due_to_other_funds' THEN 0 ELSE d.owed END
           - CASE WHEN v_moved.outgoing = 'due_from_other_funds' THEN 0 ELSE d.restricted END)
    INTO v_open
    FROM private.native_fund_cash(p_entry, v_moved.from_fund, v_moved.key) AS d;
  IF v_moved.amount > v_open AND NOT EXISTS (
    SELECT 1 FROM pg_catalog.unnest(v_found) AS f(problem)
     WHERE f.problem ->> 'reason' = 'fund_share_short'
  ) THEN
    v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
      'reason', CASE WHEN v_moved.outgoing = 'due_to_other_funds' AND EXISTS (
        SELECT 1 FROM private.native_releases_due(
          p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
          p_entry.entry_date, v_moved.from_fund) AS d
         WHERE d.amount > 0 AND d.waits_for IS NULL
      ) THEN 'loan_release_needed' ELSE 'fund_money_restricted' END,
      'fund_id', v_moved.from_fund, 'amount', GREATEST(0, v_open)));
  END IF;

$old$,
       $new$  -- What is above zero for each need counts, so one that was overdrawn hides no other.
  -- When a restriction moves, promises and what the processor holds back cover the others
  -- too, and so do fees that no money without a restriction has paid: no restriction bears them.
  v_found := v_found || ARRAY(
    WITH changes AS (
      SELECT e.entry_date AS day,
             CASE WHEN l.account_role IN (
                    'bank', 'undeposited_funds', 'processor_clearing', 'payout_in_transit',
                    'promise_receivable', 'processor_dispute_receivable') THEN NULL
                  WHEN l.restriction_key IS NULL AND l.account_role NOT IN (
                    'conditional_gift_liability', 'agent_gift_liability', 'due_to_other_funds')
                    THEN 'fees'
                  ELSE COALESCE(l.restriction_key, l.account_role) END AS need,
             pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS amount
        FROM private.accounting_entry_lines AS l
        JOIN private.accounting_entries AS e
          ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       WHERE l.tenant_id = p_entry.tenant_id
         AND l.fund_id = v_moved.from_fund
         AND e.legal_entity_id = p_entry.legal_entity_id
         AND e.native_preparation = p_entry.native_preparation
         AND (l.account_role IN ('bank', 'undeposited_funds', 'processor_clearing',
                                 'payout_in_transit', 'conditional_gift_liability',
                                 'agent_gift_liability', 'due_to_other_funds')
              OR l.restriction_key IS NOT NULL
                 AND l.restriction_key IS DISTINCT FROM v_moved.key
              OR v_moved.key IS NOT NULL
                 AND (l.account_role IN ('promise_receivable', 'processor_dispute_receivable')
                      OR l.donor_restriction = 'without_donor_restrictions'
                         AND l.account_role IN (
                           'processor_fee', 'dispute_fee', 'contribution_income', 'refund',
                           'dispute', 'other_income', 'fund_transfer',
                           'net_assets_without_donor_restrictions')))
       GROUP BY 1, 2
    ), needs AS (
      SELECT c.day, c.need,
             GREATEST(CASE WHEN c.need = 'fees' THEN -1 ELSE 1 END
                      * pg_catalog.sum(c.amount) OVER (PARTITION BY c.need ORDER BY c.day), 0)
               AS held
        FROM changes AS c
       WHERE c.need IS NOT NULL
    ), steps AS (
      SELECT p_entry.entry_date AS day, 0::NUMERIC AS cash, 0::NUMERIC AS needed
      UNION ALL
      SELECT c.day, -c.amount, 0 FROM changes AS c WHERE c.need IS NULL
      UNION ALL
      SELECT n.day, CASE WHEN n.need = 'fees' THEN n.change ELSE 0 END,
             CASE WHEN n.need = 'fees' THEN 0 ELSE n.change END
        FROM (SELECT h.day, h.need,
                     h.held - pg_catalog.lag(h.held, 1, 0::NUMERIC)
                                OVER (PARTITION BY h.need ORDER BY h.day) AS change
                FROM needs AS h) AS n
    )
    SELECT pg_catalog.jsonb_build_object(
             'reason', 'fund_money_restricted', 'fund_id', v_moved.from_fund,
             'amount', GREATEST(s.lowest, 0))
      FROM (
        SELECT pg_catalog.min(r.cash - r.needed) AS lowest
          FROM (
            SELECT d.day,
                   pg_catalog.sum(d.cash) OVER (ORDER BY d.day) AS cash,
                   pg_catalog.sum(d.needed) OVER (ORDER BY d.day) AS needed
              FROM steps AS d
          ) AS r
         WHERE r.day >= p_entry.entry_date AND r.needed > 0
      ) AS s
     WHERE v_moved.amount > s.lowest
  );

$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 12,
       $old$  IF v_moved.outgoing = 'due_from_other_funds' AND p_entry.correction IS NULL THEN
    SELECT v.content::JSONB #>> '{choices,native_books,loans_between_funds}' INTO v_policy
      FROM private.accounting_policy_in_force(
        p_entry.tenant_id, p_entry.legal_entity_id, 'posted_contributions') AS v;

    v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object('reason', CASE
      WHEN v_policy = 'none_allowed' THEN 'loans_not_allowed'
      WHEN v_policy IS DISTINCT FROM 'each_authorized' THEN 'loans_not_decided'
      WHEN ('accounting.confirm_policy'
            = ANY (authz.assignment_capabilities((p_person).assignment_id))) IS NOT TRUE
        THEN 'loan_needs_decider'
      WHEN EXISTS (
        SELECT 1 FROM public.funds AS f
         WHERE f.tenant_id = p_entry.tenant_id AND f.legal_entity_id = p_entry.legal_entity_id
           AND f.id IN (v_moved.from_fund, v_moved.to_fund) AND NOT f.is_active
      ) THEN 'loan_fund_closed' END));

  ELSIF v_moved.outgoing IN ('due_to_other_funds', 'due_from_other_funds') THEN
    SELECT a.* INTO v_loan FROM private.accounting_fund_loans AS a
     WHERE a.tenant_id = p_entry.tenant_id
       AND a.legal_entity_id = p_entry.legal_entity_id
       AND a.native_preparation = p_entry.native_preparation
       AND a.id = p_entry.loan_id
       AND (a.lender_id, a.borrower_id) = (
         CASE WHEN v_moved.outgoing = 'due_to_other_funds' THEN v_moved.to_fund ELSE v_moved.from_fund END,
         CASE WHEN v_moved.outgoing = 'due_to_other_funds' THEN v_moved.from_fund ELSE v_moved.to_fund END);

    IF NOT FOUND THEN
      RETURN ARRAY['{"reason":"loan_unknown"}'::JSONB];
    END IF;

    IF p_entry.correction IS NOT NULL AND EXISTS (
      SELECT 1 FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_entry.tenant_id AND e.id = p_entry.corrects_entry_id
         AND e.correction IS NOT NULL
    ) THEN
      RETURN ARRAY['{"reason":"loan_already_undone"}'::JSONB];
    END IF;

    IF v_moved.outgoing = 'due_to_other_funds' THEN
      SELECT e.entry_date INTO v_start
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_entry.tenant_id AND e.legal_entity_id = p_entry.legal_entity_id
         AND e.native_preparation = p_entry.native_preparation
         AND CASE WHEN v_loan.opening_amount IS NULL THEN e.id = v_loan.id AND e.loan_id = v_loan.id
                  ELSE e.origin = 'opening' END;
      IF v_start IS NULL OR p_entry.entry_date < v_start THEN
        RETURN ARRAY['{"reason":"loan_before_start"}'::JSONB];
      END IF;

      SELECT COALESCE(v_loan.opening_amount, 0) + pg_catalog.min(r.balance)
        INTO v_open
        FROM (
          SELECT d.day, pg_catalog.sum(d.amount) OVER (ORDER BY d.day) AS balance
            FROM (
              SELECT p_entry.entry_date AS day, 0::BIGINT AS amount
              UNION ALL
              SELECT e.entry_date, COALESCE(l.debit_amount, -l.credit_amount)
                FROM private.accounting_entries AS e
                JOIN private.accounting_entry_lines AS l
                  ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
               WHERE e.tenant_id = p_entry.tenant_id AND e.loan_id = v_loan.id
                 AND e.legal_entity_id = p_entry.legal_entity_id
                 AND e.native_preparation = p_entry.native_preparation
                 AND l.account_role = 'due_from_other_funds'
            ) AS d
        ) AS r
       WHERE r.day >= p_entry.entry_date;

      IF v_moved.amount > v_open THEN
        RETURN ARRAY[CASE WHEN p_entry.correction IS NOT NULL
          THEN '{"reason":"loan_already_repaid"}'::JSONB
          ELSE pg_catalog.jsonb_build_object('reason', 'loan_too_much', 'amount', v_open) END];
      END IF;
    END IF;
  END IF;

  v_compares := private.native_transfer_compares($old$,
       $new$  v_compares := private.native_transfer_compares($new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 13,
       $old$o.account_role IN ('fund_transfer', 'due_from_other_funds', 'due_to_other_funds')$old$,
       $new$o.account_role = 'fund_transfer'$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 14,
       $old$i.account_role IN ('fund_transfer', 'due_from_other_funds', 'due_to_other_funds')$old$,
       $new$i.account_role = 'fund_transfer'$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 15,
       $old$o.debit_amount AS amount, o.account_role AS outgoing$old$,
       $new$o.debit_amount AS amount$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 16,
       $old$  v_compares BOOLEAN;
  v_policy TEXT;
  v_loan private.accounting_fund_loans;
  v_start DATE;
  v_open BIGINT;$old$,
       $new$  v_compares BOOLEAN;$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 18,
       $old$    IF p_origin <> 'fund_transfer' AND NOT EXISTS (
      SELECT 1 FROM public.funds AS f$old$,
       $new$    IF NOT EXISTS (
      SELECT 1 FROM public.funds AS f$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 19,
       $old$  -- A move cannot disclose the balances or status of a Fund outside these books.
  IF p_origin = 'fund_transfer' AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(fund_id UUID)
     WHERE NOT EXISTS (
       SELECT 1 FROM public.funds AS f
        WHERE f.tenant_id = p_tenant_id AND f.legal_entity_id = p_legal_entity_id
          AND f.id = l.fund_id AND f.fund_kind <> 'missionary')
  ) THEN
    refusals := '[{"reason": "fund_unknown"}]'::JSONB;
    RETURN;
  END IF;

  IF p_origin IN ('opening', 'source_fact') THEN
  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$old$,
       $new$  IF p_origin IN ('opening', 'source_fact') THEN
  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 20,
       $old$  IF EXISTS (
    SELECT 1 FROM private.accounting_fund_loans AS a
     WHERE a.tenant_id = p_tenant_id AND a.command_id = p_command_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
  END IF;

  SELECT e.id INTO v_held$old$,
       $new$  SELECT e.id INTO v_held$new$),
      ('private.native_entry_request_within(jsonb,integer)', 21,
       $old$      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE
      AND (p_entry ->> 'loan_id' ~ c_uuid) IS NOT FALSE
      AND (p_entry ->> 'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           AND pg_catalog.pg_input_is_valid(p_entry ->> 'due_on', 'date')) IS NOT FALSE$old$,
       $new$      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE$new$),
      ('tenant_guard.post_fund_transfer(uuid,uuid,jsonb,text,uuid,uuid)', 22,
       $old$IF p_transfer -> 'same_terms' = 'true'::JSONB OR p_transfer ->> 'act' = 'loan' THEN$old$,
       $new$IF p_transfer -> 'same_terms' = 'true'::JSONB THEN$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 23,
       $old$ || CASE WHEN v_entry.loan_id IS NULL THEN '{}'::JSONB
       ELSE pg_catalog.jsonb_build_object('loan_id', v_entry.loan_id) END
    || private.native_entry_shown(v_entry,$old$,
       $new$ || private.native_entry_shown(v_entry,$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 24,
       $old$v_entry.content_sha256, v_entry.posted_at, v_entry.posted_by, v_entry.loan_id$old$,
       $new$v_entry.content_sha256, v_entry.posted_at, v_entry.posted_by$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 25,
       $old$e.content_sha256, e.posted_at, e.posted_by, e.loan_id$old$,
       $new$e.content_sha256, e.posted_at, e.posted_by$new$),
      ('private.native_entry_content(private.accounting_entries,jsonb)', 26,
       $old$  ))::TEXT;$old$,
       $new$  )::TEXT;$new$),
      ('private.native_entry_content(private.accounting_entries,jsonb)', 27,
       $old$  SELECT (CASE WHEN (p_entry).loan_id IS NULL THEN '{}'::JSONB
    ELSE pg_catalog.jsonb_build_object('loan_id', (p_entry).loan_id) END
    || pg_catalog.jsonb_build_object(
    'format', CASE$old$,
       $new$  SELECT pg_catalog.jsonb_build_object(
    'format', CASE$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 28,
       $old$  IF p_origin = 'fund_transfer' AND v_entry.correction IS NULL
     AND p_lines #>> '{0,account_role}' = 'due_from_other_funds' THEN
    v_entry.loan_id := v_entry.id;
    INSERT INTO private.accounting_fund_loans (
      tenant_id, legal_entity_id, native_preparation, id, lender_id, borrower_id, due_on,
      reason, authorized_by, authorized_by_assignment_id, authorized_at, command_id
    ) VALUES (
      p_tenant_id, p_legal_entity_id, v_entry.native_preparation, v_entry.id,
      (p_lines #>> '{0,fund_id}')::UUID, (p_lines #>> '{3,fund_id}')::UUID,
      (v_request ->> 'due_on')::DATE, v_entry.reason, v_entry.posted_by,
      v_entry.posted_by_assignment_id, v_entry.posted_at, p_command_id
    );
  END IF;

  v_entry.content := private.native_entry_content$old$,
       $new$  v_entry.content := private.native_entry_content$new$),
      ('private.native_entry_role_problem(text,text)', 29,
       $old$(
               'bank', 'fund_transfer', 'due_from_other_funds', 'due_to_other_funds')
               THEN 'not_a_transfer_account' END
           WHEN p_origin = 'source_fact' THEN
             CASE WHEN p_account_role IN ('due_from_other_funds', 'due_to_other_funds') THEN 'fund_loan_account'$old$,
       $new$('bank', 'fund_transfer') THEN 'not_a_transfer_account'$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 30,
       $old$      INTO v_original.id, v_original.origin, v_original.entry_date, entry.loan_id$old$,
       $new$      INTO v_original.id, v_original.origin, v_original.entry_date$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 31,
       $old$    SELECT e.id, e.origin, e.entry_date, e.loan_id$old$,
       $new$    SELECT e.id, e.origin, e.entry_date$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 32,
       $old$  entry.origin := p_origin;
  entry.loan_id := (p_request ->> 'loan_id')::UUID;$old$,
       $new$  entry.origin := p_origin;$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 33,
       $old$     OR ((p_origin <> 'fund_transfer' OR p_request ->> 'corrects_entry_id' IS NOT NULL)
         AND pg_catalog.jsonb_exists_any(p_request, ARRAY['loan_id', 'due_on']))
     OR (p_origin <> 'fund_transfer' AND pg_catalog.jsonb_exists(p_request, 'same_terms'))$old$,
       $new$     OR (p_origin <> 'fund_transfer' AND pg_catalog.jsonb_exists(p_request, 'same_terms'))$new$),
      ('private.native_entry_request_within(jsonb,integer)', 34,
       $old$    || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
         'loan_id', (p_entry ->> 'loan_id')::UUID, 'due_on', (p_entry ->> 'due_on')::DATE))
    || CASE WHEN (p_entry ->> 'same_terms')$old$,
       $new$    || CASE WHEN (p_entry ->> 'same_terms')$new$),
      ('private.native_entry_request_within(jsonb,integer)', 35,
       $old$'lines', 'other_order', 'same_terms', 'loan_id', 'due_on']$old$,
       $new$'lines', 'other_order', 'same_terms']$new$),
      ('private.native_transfer_entry(jsonb)', 36,
       $old$'account_role', CASE v_act WHEN 'loan' THEN 'due_to_other_funds'
          WHEN 'repayment' THEN 'due_from_other_funds' ELSE 'fund_transfer' END,
        'fund_id', p_transfer -> 'to_fund_id',$old$,
       $new$'account_role', 'fund_transfer',
        'fund_id', p_transfer -> 'to_fund_id',$new$),
      ('private.native_transfer_entry(jsonb)', 37,
       $old$'account_role', CASE v_act WHEN 'loan' THEN 'due_from_other_funds'
          WHEN 'repayment' THEN 'due_to_other_funds' ELSE 'fund_transfer' END,
        'fund_id', p_transfer -> 'from_fund_id',$old$,
       $new$'account_role', 'fund_transfer',
        'fund_id', p_transfer -> 'from_fund_id',$new$),
      ('private.native_transfer_entry(jsonb)', 38,
       $old$'same_terms', p_transfer -> 'same_terms',
    'loan_id', p_transfer -> 'loan_id',
    'due_on', p_transfer -> 'due_on',$old$,
       $new$'same_terms', p_transfer -> 'same_terms',$new$),
      ('private.native_transfer_entry(jsonb)', 39,
       $old$v_restriction := CASE WHEN v_act <> 'transfer' THEN 'not_applicable'
   $old$,
       $new$v_restriction := CASE$new$),
      ('private.native_transfer_entry(jsonb)', 40,
       $old$'same_terms', 'act', 'loan_id', 'due_on'] = '{}'::JSONB
      AND CASE v_act
        WHEN 'transfer' THEN p_transfer ->> 'loan_id' IS NULL AND p_transfer ->> 'due_on' IS NULL
        WHEN 'loan' THEN p_transfer ->> 'loan_id' IS NULL
          AND (p_transfer ->> 'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') IS NOT FALSE
        WHEN 'repayment' THEN p_transfer ->> 'loan_id' ~ c_uuid AND p_transfer ->> 'due_on' IS NULL
        ELSE FALSE END
      AND (v_act = 'transfer' OR p_transfer ->> 'restriction_key' IS NULL
           AND p_transfer -> 'same_terms' = 'false'::JSONB)$old$,
       $new$'same_terms'] = '{}'::JSONB$new$),
      ('private.native_transfer_entry(jsonb)', 41,
       $old$  v_restriction TEXT;
  v_act TEXT := COALESCE(p_transfer ->> 'act', 'transfer');$old$,
       $new$  v_restriction TEXT;$new$)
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

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;


DROP FUNCTION private.native_loan_restricted(private.accounting_entries, JSONB);
DROP FUNCTION private.native_fund_cash(private.accounting_entries, UUID, TEXT);
ALTER TABLE private.accounting_entries DROP COLUMN loan_id;
DROP TABLE private.accounting_fund_loans;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
