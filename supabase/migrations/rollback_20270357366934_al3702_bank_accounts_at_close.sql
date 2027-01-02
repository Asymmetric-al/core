-- Rollback of 20270357366934_al3702_bank_accounts_at_close.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while a close holds a reason for an account that belongs to no bank account, for items of a
-- first statement or for what an earlier month left unexplained, or a statement of books that
-- started from nothing names an opening balance: the older rules take none of these. The
-- functions get their older text back in the named places. The new column and functions go.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_closes, private.bank_reconciliations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.accounting_closes AS c
     WHERE pg_catalog.jsonb_path_exists(
       c.content::JSONB,
       '$.exceptions[*] ? (@.status == "account_not_linked" || @.status == "items_open"
          || @.status == "not_explained" || exists(@.unexplained[*]))')
  ) THEN
    RAISE EXCEPTION 'a month closed with a reason that the older rules don''t know; repair forward instead'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.bank_reconciliations AS r
     WHERE r.opening_balance IS NOT NULL
       AND r.state <> 'dropped'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_entries AS e
          WHERE e.tenant_id = r.tenant_id
            AND e.legal_entity_id = r.legal_entity_id
            AND e.native_preparation = r.native_preparation
            AND e.origin = 'opening')
  ) THEN
    RAISE EXCEPTION 'a statement of books that started from nothing names an opening balance; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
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
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 1,
       $new$difference bigint, may_accept boolean, changes_sha256 text, changes jsonb, bank_account_id uuid, open_items bigint, taken_back bigint, unexplained jsonb, total bigint)$new$,
       $old$difference bigint, may_accept boolean, changes_sha256 text, changes jsonb)$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 2,
       $new$    SELECT a.account_id, a.number, k.bank_account_id,
           CASE WHEN k.bank_account_id IS NULL AND a.retired_at IS NOT NULL
                THEN 'account_retired' ELSE s.status END AS status, h.held
      FROM private.accounting_accounts AS a
$new$,
       $old$    SELECT a.account_id, a.number, k.bank_account_id,
           CASE WHEN k.bank_account_id IS NULL AND a.retired_at IS NOT NULL
                THEN 'account_retired' ELSE s.status END AS status
      FROM private.accounting_accounts AS a
$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 3,
       $new$       p_tenant_id, p_legal_entity_id, a.account_id, p_month) AS s
     -- What an account without a bank account holds: each Fund's balance, added up without
     -- signs, so that one Fund's debt to another is never evened out.
     CROSS JOIN LATERAL (
       SELECT pg_catalog.sum(pg_catalog.abs(f.balance))::BIGINT AS held
         FROM (
           SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS balance
             FROM private.accounting_entry_lines AS l
             JOIN private.accounting_entries AS e
               ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
            WHERE k.bank_account_id IS NULL
              AND l.tenant_id = p_tenant_id
              AND l.account_id = a.account_id
              AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
            GROUP BY l.fund_id
         ) AS f
     ) AS h
     WHERE a.tenant_id = p_tenant_id
$new$,
       $old$       p_tenant_id, p_legal_entity_id, a.account_id, p_month) AS s
     WHERE a.tenant_id = p_tenant_id
$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 4,
       $new$       AND (k.bank_account_id IS NOT NULL OR h.held <> 0)
$new$,
       $old$       AND (k.bank_account_id IS NOT NULL OR EXISTS (
         SELECT 1
           FROM private.accounting_entry_lines AS l
           JOIN private.accounting_entries AS e
             ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          WHERE l.tenant_id = p_tenant_id
            AND l.account_id = a.account_id
            AND e.entry_date < (p_month + INTERVAL '1 month')::DATE
         HAVING pg_catalog.count(*) > 0 AND (a.retired_at IS NULL
           OR pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0)))
$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 5,
       $new$    SELECT a.account_id, a.number, a.bank_account_id, a.held, v.number AS covers,$new$,
       $old$    SELECT a.account_id, a.number, a.bank_account_id, v.number AS covers,$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 6,
       $new$  ), own AS MATERIALIZED (
    SELECT n.account_id, n.status, n.bank_account_id,
$new$,
       $old$  ), known AS MATERIALIZED (
    SELECT n.account_id, n.number, n.status,
$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 7,
       $new$           CASE WHEN n.status = 'reconciled' THEN 0
             WHEN n.status IN ('account_not_linked', 'account_retired') THEN n.held
             ELSE (
$new$,
       $old$           CASE WHEN n.status = 'reconciled' THEN 0 ELSE (
$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 9,
       $new$      FROM stand AS n
  ),
  -- The items of a first statement that nothing explains. What the books still miss counts in
  -- every month, what is on its way to the bank only in the last month of a fiscal year. What
  -- takes back an entry that the bank confirmed is not on its way, so it counts there too.
  item AS MATERIALIZED (
    SELECT i.account_id, pg_catalog.sum(pg_catalog.abs(i.amount))::BIGINT AS amount,
           COALESCE(pg_catalog.sum(pg_catalog.abs(i.amount))
             FILTER (WHERE i.takes_back), 0)::BIGINT AS taken_back
      FROM (
        SELECT n.account_id, i.amount, FALSE AS takes_back
          FROM stand AS n
         CROSS JOIN book AS b
         CROSS JOIN LATERAL private.bank_opening_items_open(
           p_tenant_id, n.bank_account_id, b.ends) AS i
         WHERE i.missing_from = 'books' OR b.closes_year
        UNION ALL
        SELECT n.account_id, pg_catalog.sum(l.amount), TRUE
          FROM stand AS n
          JOIN book AS b ON b.closes_year
          JOIN private.bank_reconciliations AS r
            ON r.tenant_id = p_tenant_id
           AND r.bank_account_id = n.bank_account_id
           AND r.number = n.covers
           AND r.state <> 'dropped'
         CROSS JOIN LATERAL private.bank_reconciliation_lines(p_tenant_id, r.id) AS l
         WHERE l.group_id IS NULL
           AND l.item_date <= b.ends
           AND EXISTS (
             SELECT 1
               FROM private.bank_reconciliation_members AS m
               JOIN private.bank_reconciliations AS w
                 ON w.tenant_id = p_tenant_id AND w.id = m.reconciliation_id
              WHERE m.tenant_id = p_tenant_id
                AND m.entry_id = l.corrects_entry_id
                AND w.bank_account_id = r.bank_account_id
                AND w.number <= r.number)
         GROUP BY n.account_id, l.entry_id
      ) AS i
     GROUP BY i.account_id
  ),
  rest AS MATERIALIZED (
    SELECT u.*
      FROM private.close_bank_unexplained(
        p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS u
  ),
  -- Of what a month was closed with and what the same bank account is off by now, the larger
  -- counts. Different bank accounts add up.
  known AS MATERIALIZED (
    SELECT a.account_id, a.number,
           CASE WHEN o.status <> 'reconciled' THEN o.status
             WHEN i.amount > 0 THEN 'items_open'
             WHEN r.list IS NOT NULL THEN 'not_explained'
             ELSE 'reconciled' END AS status,
           o.reconciled_through, o.reconciliation_id, o.bank_account_id, o.changes,
           COALESCE(i.amount, 0) AS open_items, COALESCE(i.taken_back, 0) AS taken_back,
           n.amount AS difference,
           COALESCE(r.list, '[]'::JSONB) AS unexplained,
           CASE WHEN r.list IS NULL THEN n.amount ELSE r.amount
             + CASE WHEN r.is_larger THEN 0 ELSE n.amount END END AS total
      FROM private.accounting_accounts AS a
      LEFT JOIN own AS o ON o.account_id = a.account_id
      LEFT JOIN item AS i ON i.account_id = a.account_id
     CROSS JOIN LATERAL (
       SELECT CASE WHEN o.account_id IS NULL THEN 0
                ELSE o.difference + COALESCE(i.amount, 0) END AS amount
     ) AS n
     CROSS JOIN LATERAL (
       SELECT CASE WHEN pg_catalog.bool_and(u.amount IS NOT NULL)
                THEN pg_catalog.sum(u.amount)::BIGINT END AS amount,
              pg_catalog.bool_or(u.bank_account_id = o.bank_account_id) IS TRUE AS is_larger,
              pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                'why', u.why, 'bank_account_id', u.bank_account_id,
                'bank_account', u.bank_account, 'month', u.month, 'amount', u.amount)
                ORDER BY u.month, u.bank_account_id) AS list
         FROM rest AS u
        WHERE u.account_id = a.account_id
          AND (u.bank_account_id = o.bank_account_id
               AND (n.amount IS NULL OR u.amount <= n.amount)) IS NOT TRUE
     ) AS r
     WHERE a.tenant_id = p_tenant_id
       AND (o.account_id IS NOT NULL OR r.list IS NOT NULL)
  )
  SELECT k.account_id, k.number, k.status, k.reconciled_through, k.reconciliation_id,
         k.difference,
         k.status <> 'reconciled'
           AND (NOT b.closes_year OR COALESCE((
             SELECT pg_catalog.bool_and(o.total IS NOT NULL)
                    AND pg_catalog.sum(o.total) <= e.amount
               FROM known AS o), FALSE)),
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(k.changes::TEXT, 'UTF8')), 'hex'),
         COALESCE(k.changes, '[]'::JSONB),
         k.bank_account_id, k.open_items, k.taken_back, k.unexplained, k.total
$new$,
       $old$      FROM stand AS n
  )
  SELECT k.account_id, k.number, k.status, k.reconciled_through, k.reconciliation_id,
         k.difference,
         k.status IN ('not_reconciled', 'evidence_changed')
           AND (NOT b.closes_year OR COALESCE((
             SELECT pg_catalog.bool_and(o.difference IS NOT NULL)
                    AND pg_catalog.sum(o.difference) <= e.amount
               FROM known AS o), FALSE)),
         pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(k.changes::TEXT, 'UTF8')), 'hex'),
         COALESCE(k.changes, '[]'::JSONB)
$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 10,
       $new$p_native_preparation bigint, p_month date, p_details boolean DEFAULT true)$new$,
       $old$p_native_preparation bigint, p_month date)$old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 11,
       $new$           CASE WHEN p_details THEN (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object($new$,
       $old$           (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object($old$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', 12,
       $new$AND r.counts = (r.group_id IS NULL)) END AS changes,$new$,
       $old$AND r.counts = (r.group_id IS NULL)) AS changes,$old$),
      ('private.close_bank_accounts(uuid,uuid,bigint,date)', 3,
       $new$p_tenant_id, p_legal_entity_id, p_native_preparation, p_month, FALSE) AS s$new$,
       $old$p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS s$old$),
      ('private.close_bank_accounts(uuid,uuid,bigint,date)', 1,
       $new$         CASE WHEN pg_catalog.bool_and(o.total IS NOT NULL)
              THEN pg_catalog.sum(o.total) END::BIGINT,
$new$,
       $old$         CASE WHEN pg_catalog.bool_and(o.difference IS NOT NULL)
              THEN pg_catalog.sum(o.difference) END::BIGINT,
$old$),
      ('private.close_bank_accounts(uuid,uuid,bigint,date)', 2,
       $new$'difference', o.total)$new$,
       $old$'difference', o.difference)$old$),
      ('private.accounting_close_view(uuid,uuid,bigint,date)', 1,
       $new$                 'may_accept', b.may_accept, 'bank_account_id', b.bank_account_id,
                 'open_items', b.open_items, 'taken_back', b.taken_back,
                 'unexplained', b.unexplained)
$new$,
       $old$                 'may_accept', b.may_accept)
$old$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)', 1,
       $new$                   'reconciliation_id', b.item -> 'reconciliation_id',
                   'bank_account_id', b.item -> 'bank_account_id',
                   'open_items', b.item -> 'open_items',
                   'unexplained', b.item -> 'unexplained',
$new$,
       $old$                   'reconciliation_id', b.item -> 'reconciliation_id',
$old$),
      ('private.bank_reconciliation_figures(uuid,uuid)', 3,
       $new$      CASE WHEN v_opening_off <> 0 THEN 'opening_unexplained' END,
      CASE WHEN v_work.number = 1 AND EXISTS (
        SELECT 1
          FROM private.bank_opening_items_open(
            p_tenant_id, v_work.bank_account_id, v_work.end_date) AS i
         WHERE i.missing_from = 'books'
      ) THEN 'opening_item_not_entered' END,
$new$,
       $old$      CASE WHEN v_opening_off <> 0 THEN 'opening_unexplained' END,
$old$),
      ('private.bank_reconciliation_content(uuid,uuid)', 1,
       $new$                 'amount', i.amount, 'missing_from', i.missing_from)
                 ORDER BY i.item_date, i.id), '[]'::JSONB)
$new$,
       $old$                 'amount', i.amount) ORDER BY i.item_date, i.id), '[]'::JSONB)
$old$),
      ('tenant_guard.read_bank_reconciliation(uuid,uuid,uuid)', 1,
       $new$                      'amount', i.amount, 'missing_from', i.missing_from)
                      ORDER BY i.item_date, i.reference, i.id), '[]'::JSONB)
$new$,
       $old$                      'amount', i.amount) ORDER BY i.item_date, i.reference, i.id), '[]'::JSONB)
$old$),
      ('private.bank_reconciliation_proposals(uuid,uuid)', 1,
       $new$      FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k
      LEFT JOIN private.bank_reconciliation_open_items AS i
        ON i.tenant_id = p_tenant_id AND i.id = k.open_item_id
     WHERE k.group_id IS NULL AND NOT k.matched_later
       -- Money that was at the bank before is matched with its entry, never with a new line.
       AND i.missing_from IS DISTINCT FROM 'books'
$new$,
       $old$      FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k
     WHERE k.group_id IS NULL AND NOT k.matched_later
$old$),
      ('private.guard_bank_reconciliation_work()', 1,
       $new$to_jsonb(NEW)
          - ARRAY['item_date', 'reference', 'amount', 'missing_from']
$new$,
       $old$to_jsonb(NEW) - ARRAY['item_date', 'reference', 'amount']
$old$),
      ('private.guard_bank_reconciliation_work()', 2,
       $new$to_jsonb(OLD)
          - ARRAY['item_date', 'reference', 'amount', 'missing_from'] THEN
$new$,
       $old$to_jsonb(OLD) - ARRAY['item_date', 'reference', 'amount'] THEN
$old$),
      ('private.guard_accounting_account()', 1,
       $new$  IF TG_OP = 'UPDATE' AND OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN
    -- An older view of the books would miss an entry that another session just posted.
    IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('accounting_books:' || NEW.tenant_id::TEXT, 0));

    IF private.accounting_account_holds_money(NEW.tenant_id, NEW.account_id) THEN
      RAISE EXCEPTION 'accounting_accounts: a bank account that holds money is never retired'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
$new$,
       $old$  RETURN NEW;
$old$),
      ('tenant_guard.change_accounting_account(uuid,uuid,text,uuid,bigint,text,text,text,text,uuid,uuid)', 1,
       $new$      ) THEN 'role_needs_account'
      WHEN private.accounting_account_holds_money(v_before.tenant_id, v_before.account_id)
        THEN 'account_holds_money'
    END;
  ELSE
$new$,
       $old$      ) THEN 'role_needs_account'
    END;
  ELSE
$old$),
      ('tenant_guard.link_bank_ledger(uuid,uuid,uuid,uuid,text,bigint,uuid,uuid)', 1,
       $new$    WHEN v_ledger.retired_at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM private.accounting_entry_lines AS l
       WHERE l.tenant_id = v_ctx.tenant_id
         AND l.account_id = v_ledger.account_id) THEN 'account_retired'
$new$,
       $old$    WHEN v_ledger.retired_at IS NOT NULL THEN 'account_retired'
$old$),
      ('tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)', 1,
       $new$    'refusals', v_check.refusals || (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'reason', 'balance_is_reconciled', 'bank_account', r.bank_account,
               'end_date', r.end_date) ORDER BY r.account_id), '[]'::JSONB)
        FROM private.reconciled_balance_problem(
          v_ctx.tenant_id, (v_check.entry).entry_date, v_check.lines) AS r
        JOIN private.accounting_accounts AS a
          ON a.tenant_id = v_ctx.tenant_id
         AND a.account_id = r.account_id
         AND a.legal_entity_id = v_entity
         AND a.native_preparation = (v_check.entry).native_preparation)
$new$,
       $old$    'refusals', v_check.refusals
$old$),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)', 1,
       $new$                 'is_retired', a.retired_at IS NOT NULL,
                 'has_lines', EXISTS (
                   SELECT 1 FROM private.accounting_entry_lines AS l
                    WHERE l.tenant_id = v_ctx.tenant_id AND l.account_id = a.account_id),
$new$,
       $old$                 'is_retired', a.retired_at IS NOT NULL,
$old$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 1,
       $new$    WHEN v_last.id IS NOT NULL
         AND (v_given.opening_balance IS NOT NULL OR v_items <> '[]'::JSONB)
      THEN 'opening_not_asked'
    WHEN v_given.opening_balance IS NULL AND (v_has_opening OR v_items <> '[]'::JSONB)
      THEN 'opening_balance_missing'
    WHEN NOT v_has_opening AND EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_items) AS i(missing_from TEXT)
       WHERE i.missing_from IS NULL) THEN 'open_item_kind_missing'
$new$,
       $old$    WHEN v_has_opening AND v_given.opening_balance IS NULL THEN 'opening_balance_missing'
    WHEN NOT v_has_opening
         AND (v_given.opening_balance IS NOT NULL OR v_items <> '[]'::JSONB)
      THEN 'opening_not_asked'
$old$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 2,
       $new$        AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT, missing_from TEXT)
     WHERE (i."date" >= DATE '1900-01-01'
            AND COALESCE(i.missing_from, 'bank') IN ('bank', 'books')
$new$,
       $old$        AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
     WHERE (i."date" >= DATE '1900-01-01'
$old$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 3,
       $new$         AND i.amount IS DISTINCT FROM o.amount) THEN 'open_item_is_matched'
    WHEN NOT v_has_opening AND EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_to_recordset(v_items) AS i(amount BIGINT, missing_from TEXT)
        JOIN private.bank_lines_before(
          v_ctx.tenant_id, p_bank_account_id, v_scope.opening_date) AS b ON b.amount = -i.amount
       GROUP BY b.amount, b.lines
      HAVING pg_catalog.bool_or(i.missing_from = 'bank')
         AND b.lines > pg_catalog.count(*) FILTER (WHERE i.missing_from = 'books'))
      THEN 'open_item_is_at_bank'
$new$,
       $old$         AND i.amount IS DISTINCT FROM o.amount) THEN 'open_item_is_matched'
$old$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 4,
       $new$     SET item_date = i."date", reference = i.reference, amount = i.amount,
         missing_from = CASE WHEN NOT v_has_opening THEN i.missing_from END
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT, missing_from TEXT)
$new$,
       $old$     SET item_date = i."date", reference = i.reference, amount = i.amount
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
$old$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 5,
       $new$     AND (o.item_date, o.reference, o.amount, o.missing_from)
         IS DISTINCT FROM (i."date", i.reference, i.amount,
                           CASE WHEN NOT v_has_opening THEN i.missing_from END);
$new$,
       $old$     AND (o.item_date, o.reference, o.amount) IS DISTINCT FROM (i."date", i.reference, i.amount);
$old$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 6,
       $new$    tenant_id, id, reconciliation_id, item_date, reference, amount, missing_from
  )
  SELECT v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_work.id, i."date", i.reference, i.amount,
         CASE WHEN NOT v_has_opening THEN i.missing_from END
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT, missing_from TEXT)
$new$,
       $old$    tenant_id, id, reconciliation_id, item_date, reference, amount
  )
  SELECT v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_work.id, i."date", i.reference, i.amount
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     -- The others read what this one answers.
     ORDER BY v.target <> 'private.close_bank_account_states(uuid,uuid,bigint,date,boolean)', v.target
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

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    -- What a function answers with can't change in place.
    IF change.target = 'private.close_bank_account_states(uuid,uuid,bigint,date,boolean)' THEN
      EXECUTE 'DROP FUNCTION ' || change.target;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE ALL ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;

DROP FUNCTION private.close_bank_unexplained(UUID, UUID, BIGINT, DATE);
DROP FUNCTION private.bank_opening_items_open(UUID, UUID, DATE);
DROP FUNCTION private.bank_lines_before(UUID, UUID, DATE);
DROP FUNCTION private.accounting_account_holds_money(UUID, UUID);
ALTER TABLE private.bank_reconciliation_open_items DROP COLUMN missing_from;

COMMENT ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE) IS
  'How far each bank account of the books is reconciled for the close of a month: its status, the last day that is right, the first reconciliation to put right, how far it is off (NULL when nobody knows) and whether a person may accept that (AL-3702).';
COMMENT ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) IS
  'The bank accounts of the books that are not reconciled to 0.00 through the last day of a month. A person can accept that for the month, or at the end of a fiscal year only within the amount of the accounting policy (AL-3702).';

COMMIT;
