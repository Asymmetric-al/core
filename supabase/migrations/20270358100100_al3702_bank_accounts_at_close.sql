-- EXPAND-EXCEPTION: The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. private.close_bank_account_states is dropped and made again in one statement block, because it answers with more columns; only functions of this database call it, and they change in the same transaction. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 One column without a default is added to private.bank_reconciliation_open_items, which holds a few items per bank account and none yet: no books in Asym have started anywhere.
-- AL-3702 for books in Asym (native fund accounting, tasks 8.2 and 8.3): every bank account of
-- the books can be explained at a month end.
--
-- 1. An account that belongs to no bank account in Asym is asked for only when some Fund has a
--    balance in it on the last day (private.close_bank_account_states). Until now one line was
--    enough, so an account that was emptied and retired kept its month open for good. Zero in
--    total but not in every Fund is still asked for: one Fund owes the other.
-- 2. The close takes a reason for such an account as for one that isn't reconciled, because no
--    bank keeps cash. It is off by each Fund's balance, added up without signs. In the last
--    month of a fiscal year that counts under the exception standard of the policy.
-- 3. An account with the role bank is retired only when no Fund has a balance in it
--    (account_holds_money). The guard of the chart holds that for every writer, under the lock
--    of the books and in a fresh view of them (read_committed_required). A later reversal can
--    still post to the account.
-- 4. A retired account that was used can still belong to a bank account, so that the months in
--    which it held money can be reconciled. It takes no new entry. has_lines of
--    tenant_guard.read_bank_reconciliations tells which accounts were used.
-- 5. The first statement of a bank account may name an opening balance and what explains it,
--    also in books that started from nothing. There each item says where it is missing
--    (missing_from): at the bank, as a check on its way, or in the books, as money that was
--    already at the bank, which an entry has to hold before the statement can finish
--    (opening_item_not_entered). private.bank_opening_items_open tells what nothing explains.
--    Books that started with an opening keep what they had.
-- 6. The preview of an entry names the finished reconciliation that protects the balance of its
--    day, as posting refuses it (balance_is_reconciled), for the accounts of its own books only.
-- 7. Every bank account that the books know counts once, with what it is off by now, also when
--    it belongs to no account any more or an earlier month was closed with an amount for it
--    (private.close_bank_unexplained). The close keeps which bank account a reason was about.
-- 8. What the books miss of a first statement counts in every month. In the last month of a
--    fiscal year what is on its way to the bank counts too (items_open), with what is open of an
--    entry that takes back one the bank confirmed (taken_back). Lines of the bank that nobody
--    matched count without signs (rows_unmatched).
--
-- Locks. ACCESS EXCLUSIVE on private.bank_reconciliation_open_items for the new column, and
-- those of the functions' own rows in the catalogue.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops with 42701 (the
-- column is already there) and changes nothing. Whether the file has committed:
-- SELECT pg_get_functiondef('tenant_guard.change_accounting_account(uuid,uuid,text,uuid,bigint,text,text,text,text,uuid,uuid)'::regprocedure) LIKE '%account_holds_money%';
-- Down: rollback_20270358100100_al3702_bank_accounts_at_close.sql, which refuses while a close
-- holds a reason that the older rules don't know, or a statement of books that started from
-- nothing names an opening balance.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- A close that doesn't say which bank account a reason was about can't be counted by itself.
-- There is none: no books in Asym have started anywhere.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.accounting_closes AS c
     WHERE pg_catalog.jsonb_path_exists(
       c.content::JSONB, '$.exceptions[*] ? (!exists(@.bank_account_id))')
  ) THEN
    RAISE EXCEPTION 'a month was closed with a reason that names no bank account; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

-- What a statement says about an item that explains its opening balance.
ALTER TABLE private.bank_reconciliation_open_items
  ADD COLUMN missing_from TEXT
  CONSTRAINT bank_reconciliation_open_items_missing_check
  CHECK (missing_from IN ('bank', 'books'));
COMMENT ON COLUMN private.bank_reconciliation_open_items.missing_from IS
  'Where an item of a first statement is still missing, in books that started from nothing: bank (a check or a deposit on its way) or books (money that was already at the bank). NULL in books that started with an opening, whose opening balance holds it already (AL-3702).';
GRANT UPDATE (missing_from) ON private.bank_reconciliation_open_items TO tenant_guard;

CREATE FUNCTION private.accounting_account_holds_money(p_tenant_id UUID, p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
      FROM private.accounting_accounts AS a
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = a.tenant_id AND l.account_id = a.account_id
     WHERE a.tenant_id = p_tenant_id
       AND a.account_id = p_account_id
       AND a.account_role = 'bank'
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0);
$function$;

CREATE FUNCTION private.bank_lines_before(
  p_tenant_id UUID, p_bank_account_id UUID, p_day DATE
)
RETURNS TABLE (amount BIGINT, lines BIGINT)
LANGUAGE sql
STABLE
SET search_path = ''
SET jit = off
AS $function$
  SELECT CASE o.direction WHEN 'money_in' THEN o.amount_minor ELSE -o.amount_minor END,
         pg_catalog.count(*)
    FROM private.current_bank_rows(p_tenant_id, p_bank_account_id) AS o
   WHERE o.booking_status = 'posted' AND o.bank_date < p_day
   GROUP BY 1;
$function$;

CREATE FUNCTION private.bank_opening_items_open(
  p_tenant_id UUID, p_bank_account_id UUID, p_through DATE
)
RETURNS TABLE (open_item_id UUID, missing_from TEXT, amount BIGINT)
LANGUAGE sql
STABLE
SET search_path = ''
SET jit = off
AS $function$
  WITH item AS MATERIALIZED (
    SELECT i.id, i.item_date, i.amount, COALESCE(i.missing_from, 'books') AS missing_from,
           pg_catalog.sign(i.amount) AS side, m.group_id, p.opening_date,
           w.state = 'finished' OR s.starts_on <= p_through AS in_time
      FROM private.bank_reconciliations AS r
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = r.tenant_id
       AND p.legal_entity_id = r.legal_entity_id
       AND p.preparation = r.native_preparation
      JOIN private.bank_reconciliation_open_items AS i
        ON i.tenant_id = p_tenant_id AND i.reconciliation_id = r.id
      LEFT JOIN private.bank_reconciliation_members AS m
        ON m.tenant_id = p_tenant_id AND m.open_item_id = i.id
      LEFT JOIN private.bank_reconciliations AS w
        ON w.tenant_id = p_tenant_id AND w.id = m.reconciliation_id
      LEFT JOIN LATERAL private.bank_reconciliation_start(p_tenant_id, w.id) AS s ON TRUE
     WHERE r.tenant_id = p_tenant_id
       AND r.bank_account_id = p_bank_account_id
       AND r.number = 1
       AND r.state <> 'dropped'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_entries AS e
          WHERE e.tenant_id = r.tenant_id
            AND e.legal_entity_id = r.legal_entity_id
            AND e.native_preparation = r.native_preparation
            AND e.origin = 'opening')
  ),
  -- What else a match holds that can explain its items: an entry the other way round is what
  -- the books were missing, a line of the bank the same way is what the bank was.
  beside AS MATERIALIZED (
    SELECT g.group_id, g.side,
           COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, l.credit_amount))
             FILTER (WHERE (l.debit_amount IS NULL) = (g.side = 1)), 0) AS entered,
           COALESCE(pg_catalog.sum(o.amount_minor)
             FILTER (WHERE (o.direction = 'money_in') = (g.side = 1)), 0) AS banked
      FROM (SELECT DISTINCT i.group_id, i.side FROM item AS i WHERE i.group_id IS NOT NULL) AS g
      JOIN private.bank_reconciliation_members AS m
        ON m.tenant_id = p_tenant_id AND m.group_id = g.group_id
      LEFT JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = p_tenant_id AND l.entry_id = m.entry_id AND l.ordinal = m.ordinal
      LEFT JOIN private.bank_evidence_observations AS o
        ON o.tenant_id = p_tenant_id AND o.observation_id = m.observation_id
     GROUP BY g.group_id, g.side
  ),
  stand AS MATERIALIZED (
    SELECT i.*,
           COALESCE(pg_catalog.sum(pg_catalog.abs(i.amount))
             FILTER (WHERE i.missing_from = 'books') OVER same <= b.entered, FALSE) AS books_entered,
           COALESCE(pg_catalog.sum(pg_catalog.abs(i.amount)) OVER same <= b.entered, FALSE)
             AS entered,
           COALESCE(pg_catalog.sum(pg_catalog.abs(i.amount)) OVER same <= b.entered + b.banked
             AND i.in_time, FALSE) AS shown
      FROM item AS i
      LEFT JOIN beside AS b ON b.group_id = i.group_id AND b.side = i.side
    WINDOW same AS (PARTITION BY i.group_id, i.side)
  ),
  before AS MATERIALIZED (
    SELECT b.amount, b.lines
      FROM (SELECT DISTINCT i.opening_date FROM item AS i WHERE i.missing_from = 'bank') AS a
     CROSS JOIN LATERAL private.bank_lines_before(
       p_tenant_id, p_bank_account_id, a.opening_date) AS b
  ),
  -- A line that the bank showed before the first statement is never on its way, whatever the
  -- item says. One line stands for one item of its amount.
  counted AS (
    SELECT s.*,
           s.missing_from = 'bank' AND COALESCE(b.lines, 0) >=
             pg_catalog.row_number() OVER (
               PARTITION BY s.missing_from, s.amount
               ORDER BY s.entered DESC, s.shown, s.item_date, s.id)
             + pg_catalog.count(*) FILTER (WHERE s.missing_from = 'books')
                 OVER (PARTITION BY s.amount) AS at_bank
      FROM stand AS s
      LEFT JOIN before AS b ON b.amount = -s.amount
  )
  SELECT c.id, CASE WHEN c.at_bank THEN 'books' ELSE c.missing_from END, c.amount
    FROM counted AS c
   WHERE NOT CASE WHEN c.at_bank THEN c.entered
                  WHEN c.missing_from = 'books' THEN c.books_entered
                  ELSE c.shown END;
$function$;

CREATE FUNCTION private.close_bank_unexplained(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_month DATE
)
RETURNS TABLE (
  account_id UUID, why TEXT, bank_account_id UUID, bank_account TEXT, month DATE, amount BIGINT
)
LANGUAGE sql
STABLE
SET search_path = ''
SET jit = off
AS $function$
  WITH book AS MATERIALIZED (
    SELECT (p_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE AS ends,
           EXTRACT(MONTH FROM p_month + INTERVAL '1 month') = p.fiscal_year_first_month
             AS closes_year,
           CASE WHEN EXISTS (
             SELECT 1 FROM private.accounting_entries AS e
              WHERE e.tenant_id = p_tenant_id
                AND e.legal_entity_id = p_legal_entity_id
                AND e.native_preparation = p_native_preparation
                AND e.origin = 'opening') THEN p.opening_date END AS opened_on
      FROM private.accounting_native_preparations AS p
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  ),
  -- What a month was closed with speaks of a bank account, or of cash that no bank account kept.
  -- NULL is an amount that nobody knew.
  said AS MATERIALIZED (
    SELECT c.period_start, h.changed_at AS closed_at, y.*
      FROM private.accounting_closes AS c
      JOIN private.accounting_period_changes AS h
     USING (tenant_id, legal_entity_id, native_preparation, sequence)
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.content::JSONB -> 'exceptions') AS x(item)
     CROSS JOIN LATERAL (
       SELECT (x.item ->> 'bank_account_id')::UUID AS bank_account_id,
              CASE WHEN x.item ->> 'bank_account_id' IS NULL
                THEN (x.item ->> 'account_id')::UUID END AS account_id,
              NULLIF(x.item ->> 'difference', 'unknown')::BIGINT AS amount
        WHERE x.item ->> 'status' <> 'not_explained'
       UNION ALL
       SELECT (u.item ->> 'bank_account_id')::UUID, NULL, NULL
         FROM pg_catalog.jsonb_array_elements(x.item -> 'unexplained') AS u(item)
        WHERE u.item ->> 'why' = 'unlinked'
     ) AS y
     WHERE c.tenant_id = p_tenant_id
       AND c.legal_entity_id = p_legal_entity_id
       AND c.native_preparation = p_native_preparation
       AND c.period_start < p_month
       AND c.content LIKE '%"exceptions": [{%'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_period_changes AS n
          WHERE (n.tenant_id, n.legal_entity_id, n.native_preparation, n.period_start)
                = (c.tenant_id, c.legal_entity_id, c.native_preparation, c.period_start)
            AND n.sequence > c.sequence)
  ),
  -- The largest amount, until a statement that reaches the end of its month is finished after
  -- the close. A finish from before proves nothing about what the close accepted.
  closed AS MATERIALIZED (
    SELECT DISTINCT ON (s.bank_account_id, s.account_id)
           s.bank_account_id, s.account_id, s.period_start AS month, s.amount
      FROM said AS s
     WHERE NOT EXISTS (
       SELECT 1 FROM private.bank_reconciliations AS r
        WHERE r.tenant_id = p_tenant_id
          AND (r.bank_account_id = s.bank_account_id OR r.account_id = s.account_id)
          AND r.state = 'finished'
          AND r.end_date >= (s.period_start + INTERVAL '1 month' - INTERVAL '1 day')::DATE
          AND r.changed_at > s.closed_at)
     ORDER BY s.bank_account_id, s.account_id, s.amount DESC NULLS FIRST, s.period_start DESC
  ),
  -- Every bank account of these books, with the account it belongs to or belonged to last.
  bank AS MATERIALIZED (
    SELECT DISTINCT ON (k.bank_account_id) k.bank_account_id, k.account_id,
           private.bank_account_of_ledger(p_tenant_id, k.account_id) AS linked_id
      FROM private.bank_ledger_links AS k
     WHERE k.tenant_id = p_tenant_id
       AND k.legal_entity_id = p_legal_entity_id
       AND k.native_preparation = p_native_preparation
       AND k.account_id IS NOT NULL
     ORDER BY k.bank_account_id, k.revision DESC
  ),
  -- Giving up a statement takes its matches apart, so nothing of a bank account without an
  -- account is explained, whatever a month was closed with. A given-up statement counts until a
  -- newer one that reaches as far takes its place.
  counted AS (
    SELECT n.account_id, n.bank_account_id, c.month, c.amount,
           n.linked_id IS DISTINCT FROM n.bank_account_id AND (EXISTS (
             SELECT 1
               FROM private.current_bank_rows(p_tenant_id, n.bank_account_id) AS o
              WHERE o.booking_status = 'posted'
                AND o.bank_date <= b.ends
                AND (o.bank_date < b.opened_on) IS NOT TRUE
           ) OR EXISTS (
             SELECT 1
               FROM private.bank_reconciliations AS r
              WHERE r.tenant_id = p_tenant_id
                AND r.bank_account_id = n.bank_account_id
                AND r.native_preparation = p_native_preparation
                AND r.state = 'dropped'
                AND (r.opening_balance <> 0 OR r.closing_balance <> 0)
                AND NOT EXISTS (
                  SELECT 1 FROM private.bank_reconciliations AS w
                   WHERE w.tenant_id = p_tenant_id
                     AND w.bank_account_id = r.bank_account_id
                     AND w.command_id <> r.command_id
                     AND w.changed_at > r.changed_at
                     AND w.end_date >= r.end_date))) AS not_known
      FROM bank AS n
     CROSS JOIN book AS b
      LEFT JOIN closed AS c ON c.bank_account_id = n.bank_account_id
    UNION ALL
    SELECT c.account_id, NULL, c.month, c.amount, FALSE
      FROM closed AS c
     WHERE private.bank_account_of_ledger(p_tenant_id, c.account_id) IS NOT NULL
  )
  SELECT t.account_id, CASE WHEN t.not_known THEN 'unlinked' ELSE 'exception' END,
         t.bank_account_id, a.label,
         CASE WHEN NOT t.not_known THEN t.month END,
         CASE WHEN NOT t.not_known THEN t.amount END
    FROM counted AS t
   CROSS JOIN book AS b
    LEFT JOIN private.tenant_bank_accounts AS a
      ON a.tenant_id = p_tenant_id AND a.id = t.bank_account_id
   WHERE t.not_known OR (b.closes_year AND t.month IS NOT NULL);
$function$;

REVOKE ALL ON FUNCTION
  private.accounting_account_holds_money(UUID, UUID),
  private.bank_lines_before(UUID, UUID, DATE),
  private.bank_opening_items_open(UUID, UUID, DATE),
  private.close_bank_unexplained(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.accounting_account_holds_money(UUID, UUID),
  private.bank_lines_before(UUID, UUID, DATE),
  private.bank_opening_items_open(UUID, UUID, DATE),
  private.close_bank_unexplained(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_account_holds_money(UUID, UUID) IS
  'Whether some Fund has a balance in an account with the role bank. Such an account is never retired: the command asks here to refuse in words, and the guard of the chart asks again whoever writes (AL-3702).';
COMMENT ON FUNCTION private.bank_lines_before(UUID, UUID, DATE) IS
  'How many booked lines of a bank account lie before a day, by their signed amount (AL-3702).';
COMMENT ON FUNCTION private.bank_opening_items_open(UUID, UUID, DATE) IS
  'The items of the first statement of a bank account that nothing explains yet, in books that started from nothing. Money that was already at the bank (books) is explained by an entry in the same match. A check or a deposit on its way (bank) is explained once the bank shows it, or the books enter it, in a finished statement or in one that begins by p_through. An entry explains the amount it is matched with. An item is never on its way when the bank showed a line of its amount before the books began. Items never explain each other (AL-3702).';
COMMENT ON FUNCTION private.close_bank_unexplained(UUID, UUID, BIGINT, DATE) IS
  'What the present statements of the books don''t tell about their bank accounts, for the close of a month. exception, only in the last month of a fiscal year: the largest amount that an earlier month was closed with for a bank account (NULL when nobody knew it), until a statement of that same bank account that reaches the end of that month is finished after that close. For cash that no bank account kept, once its account belongs to one, such a finish on that account ends it. unlinked, in every month: a bank account that belongs to no account any more, while Asym holds a posted line of it or its newest given-up statement has a balance; nobody knows its amount (AL-3702).';
-- The functions below change in the named places only, so whatever else their text says stays.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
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
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 1,
       $old$difference bigint, may_accept boolean, changes_sha256 text, changes jsonb)$old$,
       $new$difference bigint, may_accept boolean, changes_sha256 text, changes jsonb, bank_account_id uuid, open_items bigint, taken_back bigint, unexplained jsonb, total bigint)$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 2,
       $old$    SELECT a.account_id, a.number, k.bank_account_id,
           CASE WHEN k.bank_account_id IS NULL AND a.retired_at IS NOT NULL
                THEN 'account_retired' ELSE s.status END AS status
      FROM private.accounting_accounts AS a
$old$,
       $new$    SELECT a.account_id, a.number, k.bank_account_id,
           CASE WHEN k.bank_account_id IS NULL AND a.retired_at IS NOT NULL
                THEN 'account_retired' ELSE s.status END AS status, h.held
      FROM private.accounting_accounts AS a
$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 3,
       $old$       p_tenant_id, p_legal_entity_id, a.account_id, p_month) AS s
     WHERE a.tenant_id = p_tenant_id
$old$,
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
$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 4,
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
$old$,
       $new$       AND (k.bank_account_id IS NOT NULL OR h.held <> 0)
$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 5,
       $old$    SELECT a.account_id, a.number, a.bank_account_id, v.number AS covers,$old$,
       $new$    SELECT a.account_id, a.number, a.bank_account_id, a.held, v.number AS covers,$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 6,
       $old$  ), known AS MATERIALIZED (
    SELECT n.account_id, n.number, n.status,
$old$,
       $new$  ), own AS MATERIALIZED (
    SELECT n.account_id, n.status, n.bank_account_id,
$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 7,
       $old$           CASE WHEN n.status = 'reconciled' THEN 0 ELSE (
$old$,
       $new$           CASE WHEN n.status = 'reconciled' THEN 0
             WHEN n.status IN ('account_not_linked', 'account_retired') THEN n.held
             ELSE (
$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 9,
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
$old$,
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
$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 10,
       $old$p_native_preparation bigint, p_month date)$old$,
       $new$p_native_preparation bigint, p_month date, p_details boolean DEFAULT true)$new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 11,
       $old$           (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object($old$,
       $new$           CASE WHEN p_details THEN (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object($new$),
      ('private.close_bank_account_states(uuid,uuid,bigint,date)', 12,
       $old$AND r.counts = (r.group_id IS NULL)) AS changes,$old$,
       $new$AND r.counts = (r.group_id IS NULL)) END AS changes,$new$),
      ('private.close_bank_accounts(uuid,uuid,bigint,date)', 3,
       $old$p_tenant_id, p_legal_entity_id, p_native_preparation, p_month) AS s$old$,
       $new$p_tenant_id, p_legal_entity_id, p_native_preparation, p_month, FALSE) AS s$new$),
      ('private.close_bank_accounts(uuid,uuid,bigint,date)', 1,
       $old$         CASE WHEN pg_catalog.bool_and(o.difference IS NOT NULL)
              THEN pg_catalog.sum(o.difference) END::BIGINT,
$old$,
       $new$         CASE WHEN pg_catalog.bool_and(o.total IS NOT NULL)
              THEN pg_catalog.sum(o.total) END::BIGINT,
$new$),
      ('private.close_bank_accounts(uuid,uuid,bigint,date)', 2,
       $old$'difference', o.difference)$old$,
       $new$'difference', o.total)$new$),
      ('private.accounting_close_view(uuid,uuid,bigint,date)', 1,
       $old$                 'may_accept', b.may_accept)
$old$,
       $new$                 'may_accept', b.may_accept, 'bank_account_id', b.bank_account_id,
                 'open_items', b.open_items, 'taken_back', b.taken_back,
                 'unexplained', b.unexplained)
$new$),
      ('tenant_guard.hard_close_accounting_period(uuid,uuid,date,bigint,text,jsonb,text,uuid,uuid)', 1,
       $old$                   'reconciliation_id', b.item -> 'reconciliation_id',
$old$,
       $new$                   'reconciliation_id', b.item -> 'reconciliation_id',
                   'bank_account_id', b.item -> 'bank_account_id',
                   'open_items', b.item -> 'open_items',
                   'unexplained', b.item -> 'unexplained',
$new$),
      ('private.bank_reconciliation_figures(uuid,uuid)', 3,
       $old$      CASE WHEN v_opening_off <> 0 THEN 'opening_unexplained' END,
$old$,
       $new$      CASE WHEN v_opening_off <> 0 THEN 'opening_unexplained' END,
      CASE WHEN v_work.number = 1 AND EXISTS (
        SELECT 1
          FROM private.bank_opening_items_open(
            p_tenant_id, v_work.bank_account_id, v_work.end_date) AS i
         WHERE i.missing_from = 'books'
      ) THEN 'opening_item_not_entered' END,
$new$),
      ('private.bank_reconciliation_content(uuid,uuid)', 1,
       $old$                 'amount', i.amount) ORDER BY i.item_date, i.id), '[]'::JSONB)
$old$,
       $new$                 'amount', i.amount, 'missing_from', i.missing_from)
                 ORDER BY i.item_date, i.id), '[]'::JSONB)
$new$),
      ('tenant_guard.read_bank_reconciliation(uuid,uuid,uuid)', 1,
       $old$                      'amount', i.amount) ORDER BY i.item_date, i.reference, i.id), '[]'::JSONB)
$old$,
       $new$                      'amount', i.amount, 'missing_from', i.missing_from)
                      ORDER BY i.item_date, i.reference, i.id), '[]'::JSONB)
$new$),
      ('private.bank_reconciliation_proposals(uuid,uuid)', 1,
       $old$      FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k
     WHERE k.group_id IS NULL AND NOT k.matched_later
$old$,
       $new$      FROM private.bank_reconciliation_lines(p_tenant_id, p_reconciliation_id) AS k
      LEFT JOIN private.bank_reconciliation_open_items AS i
        ON i.tenant_id = p_tenant_id AND i.id = k.open_item_id
     WHERE k.group_id IS NULL AND NOT k.matched_later
       -- Money that was at the bank before is matched with its entry, never with a new line.
       AND i.missing_from IS DISTINCT FROM 'books'
$new$),
      ('private.guard_bank_reconciliation_work()', 1,
       $old$to_jsonb(NEW) - ARRAY['item_date', 'reference', 'amount']
$old$,
       $new$to_jsonb(NEW)
          - ARRAY['item_date', 'reference', 'amount', 'missing_from']
$new$),
      ('private.guard_bank_reconciliation_work()', 2,
       $old$to_jsonb(OLD) - ARRAY['item_date', 'reference', 'amount'] THEN
$old$,
       $new$to_jsonb(OLD)
          - ARRAY['item_date', 'reference', 'amount', 'missing_from'] THEN
$new$),
      ('private.guard_accounting_account()', 1,
       $old$  RETURN NEW;
$old$,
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
$new$),
      ('tenant_guard.change_accounting_account(uuid,uuid,text,uuid,bigint,text,text,text,text,uuid,uuid)', 1,
       $old$      ) THEN 'role_needs_account'
    END;
  ELSE
$old$,
       $new$      ) THEN 'role_needs_account'
      WHEN private.accounting_account_holds_money(v_before.tenant_id, v_before.account_id)
        THEN 'account_holds_money'
    END;
  ELSE
$new$),
      ('tenant_guard.link_bank_ledger(uuid,uuid,uuid,uuid,text,bigint,uuid,uuid)', 1,
       $old$    WHEN v_ledger.retired_at IS NOT NULL THEN 'account_retired'
$old$,
       $new$    WHEN v_ledger.retired_at IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM private.accounting_entry_lines AS l
       WHERE l.tenant_id = v_ctx.tenant_id
         AND l.account_id = v_ledger.account_id) THEN 'account_retired'
$new$),
      ('tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)', 1,
       $old$    'refusals', v_check.refusals
$old$,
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
$new$),
      ('tenant_guard.read_bank_reconciliations(uuid,uuid)', 1,
       $old$                 'is_retired', a.retired_at IS NOT NULL,
$old$,
       $new$                 'is_retired', a.retired_at IS NOT NULL,
                 'has_lines', EXISTS (
                   SELECT 1 FROM private.accounting_entry_lines AS l
                    WHERE l.tenant_id = v_ctx.tenant_id AND l.account_id = a.account_id),
$new$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 1,
       $old$    WHEN v_has_opening AND v_given.opening_balance IS NULL THEN 'opening_balance_missing'
    WHEN NOT v_has_opening
         AND (v_given.opening_balance IS NOT NULL OR v_items <> '[]'::JSONB)
      THEN 'opening_not_asked'
$old$,
       $new$    WHEN v_last.id IS NOT NULL
         AND (v_given.opening_balance IS NOT NULL OR v_items <> '[]'::JSONB)
      THEN 'opening_not_asked'
    WHEN v_given.opening_balance IS NULL AND (v_has_opening OR v_items <> '[]'::JSONB)
      THEN 'opening_balance_missing'
    WHEN NOT v_has_opening AND EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_items) AS i(missing_from TEXT)
       WHERE i.missing_from IS NULL) THEN 'open_item_kind_missing'
$new$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 2,
       $old$        AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
     WHERE (i."date" >= DATE '1900-01-01'
$old$,
       $new$        AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT, missing_from TEXT)
     WHERE (i."date" >= DATE '1900-01-01'
            AND COALESCE(i.missing_from, 'bank') IN ('bank', 'books')
$new$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 3,
       $old$         AND i.amount IS DISTINCT FROM o.amount) THEN 'open_item_is_matched'
$old$,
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
$new$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 4,
       $old$     SET item_date = i."date", reference = i.reference, amount = i.amount
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
$old$,
       $new$     SET item_date = i."date", reference = i.reference, amount = i.amount,
         missing_from = CASE WHEN NOT v_has_opening THEN i.missing_from END
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT, missing_from TEXT)
$new$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 5,
       $old$     AND (o.item_date, o.reference, o.amount) IS DISTINCT FROM (i."date", i.reference, i.amount);
$old$,
       $new$     AND (o.item_date, o.reference, o.amount, o.missing_from)
         IS DISTINCT FROM (i."date", i.reference, i.amount,
                           CASE WHEN NOT v_has_opening THEN i.missing_from END);
$new$),
      ('tenant_guard.save_bank_reconciliation(uuid,uuid,uuid,uuid,jsonb,bigint,uuid,uuid)', 6,
       $old$    tenant_id, id, reconciliation_id, item_date, reference, amount
  )
  SELECT v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_work.id, i."date", i.reference, i.amount
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT)
$old$,
       $new$    tenant_id, id, reconciliation_id, item_date, reference, amount, missing_from
  )
  SELECT v_ctx.tenant_id, pg_catalog.gen_random_uuid(), v_work.id, i."date", i.reference, i.amount,
         CASE WHEN NOT v_has_opening THEN i.missing_from END
    FROM pg_catalog.jsonb_to_recordset(v_items)
      AS i(open_item_id UUID, "date" DATE, reference TEXT, amount BIGINT, missing_from TEXT)
$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     -- The others read what this one answers.
     ORDER BY v.target <> 'private.close_bank_account_states(uuid,uuid,bigint,date)', v.target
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

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    -- What a function answers with can't change in place.
    IF change.target = 'private.close_bank_account_states(uuid,uuid,bigint,date)' THEN
      EXECUTE 'DROP FUNCTION ' || change.target;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE ALL ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE, BOOLEAN)
  TO tenant_guard;

COMMENT ON FUNCTION private.close_bank_account_states(UUID, UUID, BIGINT, DATE, BOOLEAN) IS
  'With p_details false, only the summary, without the individual changes or their digest. How far each bank account of the books is reconciled for the close of a month: its status, the last day that is right, the first reconciliation to put right, how far it is off (NULL when nobody knows) and whether a person may accept that. An account that belongs to no bank account is off by what each Fund holds in it, added up without signs, and isn''t asked for when no Fund holds anything. difference is what the account itself is off by, with open_items: the items of its first statement that nothing explains and, in the last month of a fiscal year, taken_back, what is open of entries that correct one the bank confirmed. unexplained lists what private.close_bank_unexplained finds for the account, and total is both together, NULL when nobody knows (AL-3702).';
COMMENT ON FUNCTION private.close_bank_accounts(UUID, UUID, BIGINT, DATE) IS
  'The bank accounts of the books that are not reconciled to 0.00 through the last day of a month, or belong to no bank account and hold money, or have something unexplained from before. A person can accept that for the month, or at the end of a fiscal year only within the amount of the accounting policy (AL-3702).';

COMMIT;
