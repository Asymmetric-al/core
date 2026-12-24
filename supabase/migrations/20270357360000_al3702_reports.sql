-- AL-3702 (native fund accounting, tasks 9.1 and 9.2): the figures of the first
-- three reports of the books kept in Asym (trial balance, financial position,
-- activities by Fund), and the lines behind each figure.
--
-- 1. read_accounting_report(...): what every account holds, by Fund, donor
--    restriction and purpose, before the first month and within the months asked
--    for. The three reports are three views of these figures. One SQL statement
--    reads them all, with the mark, so they tie to the cent while a colleague posts:
--    a VOLATILE command takes a new snapshot for each statement, and two statements
--    could see two different books.
-- 2. The mark. Nothing in the books gives a true order of posting: posted_at is a
--    clock, an entry's id is random, and there is no sequence. But an entry is never
--    changed or removed, so an order that is only nearly true can be checked. The
--    mark is the last entry of the report by (posted_at, id), and how many entries
--    the report holds. Later, the entries up to the mark hold at least those of the
--    report. If there are as many, they are the same ones. If there are more (a clock
--    was set back), read_accounting_report_lines gives no lines and answers
--    report_changed: the report must be read again. So the lines never add up to
--    another figure than the one on screen, without a lock and without a sequence.
-- 3. read_accounting_report_lines(...): the lines behind one figure of a report that
--    was read before, fifty at a time, with the total of them all, and whether the
--    dates have newer entries than the report.
-- 4. read_accounting_report_gaps(...): what Asym knows to be missing or unfinished
--    up to a month, as counts. It is its own read, so a report does not wait for it.
-- 5. private.accounting_gifts_not_released(...) counts the gifts a release still has
--    to take, and private.accounting_posted_gifts_changed(...) the gifts in the books
--    that Giving knows more of. Both are definers, because the guard does not read
--    these facts of a gift. Each returns one number.
-- 6. private.accounting_report_figures(...), accounting_report_figure_lines(...) and
--    accounting_terms_not_decided(...) hold the statements the commands run. They
--    read as the guard, so its row policies and grants apply.
--
-- The state of the months is read in a statement of its own, before the figures.
-- Nobody can post into a hard-closed month without reopening it, and a reopening
-- raises the number of the last period change. That number is read before the states
-- and again within the statement of the figures. If it moved, both are read again. So
-- no month is called closed whose figures were read after it was reopened.
--
-- No answer holds the name of a donor or a worker. A Fund that serves one worker
-- comes back without its name. The reason and the reference of an entry are free text
-- and are left out; the entry itself shows them.
--
-- All three commands read only and need accounting.view. They follow the entity rules
-- of the other accounting reads.
--
-- A gift whose donor terms Asym cannot tell, or whose split staff changed, belongs to
-- no set of terms, and nobody can decide it. It has a count of its own
-- (gifts_without_terms), as on the page of the donor terms.
--
-- There is no count of gifts that are released but not posted: a release and its
-- entries are stored together, and the database proves it at commit (20270357359000).
--
-- What the books don't say about a posted gift. A release posts a gift at the amount
-- it was given with. A refund, a dispute, a void, a write-off and a correction by staff
-- reach the books only with a later slice, also when the money had already gone back
-- before the release. Until then gifts_changed counts these gifts, each once:
-- - Money went back when refunds and disputes, less what came back, are more than
--   nothing. This is the amount "returned" of the release review. So a refund that
--   failed and a dispute that was won leave the gift whole and don't count.
-- - A void, a write-off, a correction or a gift date decided again counts, by the rule
--   of private.accounting_gift_kind. A gift with one of these can't be released, so it
--   came after the entry. This rule can't tell a correction that was taken back later,
--   so the page says "corrected" and not that the gift differs. A gift that is only
--   shown as anonymous has not changed.
-- - The revision of the posting intent is not used: private.posted_gift_revision_state
--   also counts a failed refund, a changed label and a gift shown as anonymous.
-- - The count belongs to the months of the gift's entry, because there stands the
--   figure that says too much or too little. The day on which a refund will be booked
--   is for the slice that books it to decide.
-- That slice has to leave out here what it books.
--
-- For the slice of the hard close: a report on screen notices new entries only, by
-- their number. A month that is reopened, with nothing posted yet, would go on being
-- called hard closed there until the report is read again. That slice has to give
-- the number of the last period change in both answers, so that the page can offer to
-- read again when it moved.
--
-- Expand only: no table, no index, nothing is backfilled and no function is replaced.
--
-- Locks. The commands take the locks every human command takes (tenant row and
-- assignment FOR SHARE) and no other. This file locks no table. lock_timeout = '5s'
-- stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops
-- at its first statement, CREATE FUNCTION private.accounting_gifts_not_released, with
-- SQLSTATE 42723 (duplicate_function) and changes nothing. Whether the file has
-- committed:
-- SELECT to_regprocedure('private.accounting_gifts_not_released(uuid,uuid,date,date)') IS NOT NULL;
-- Down: rollback_20270357360000_al3702_reports.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_gifts_not_released(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_before DATE
)
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT pg_catalog.count(*)
      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.gift_date >= p_from
       AND g.gift_date < p_before
       AND NOT g.recorded_outside_asym
       AND (b.livemode IS NOT FALSE
            OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_entries AS e
          WHERE e.tenant_id = g.tenant_id
            AND e.posted_gift_id = g.id
            AND e.entry_kind IN ('void', 'write_off'))
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = g.tenant_id
            AND s.posted_gift_id = g.id
            AND s.action = 'imported_void')
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = g.tenant_id
            AND i.posted_gift_id = g.id)
  );
END;
$$;

ALTER FUNCTION private.accounting_gifts_not_released(UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_not_released(UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_not_released(UUID, UUID, DATE, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gifts_not_released(UUID, UUID, DATE, DATE) IS
  'How many posted gifts with a gift date from a day until before another are not released to the books yet. Gifts recorded outside Asym, test payments, and void or written-off gifts do not count (AL-3702).';

CREATE FUNCTION private.accounting_posted_gifts_changed(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_before DATE
)
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    SELECT pg_catalog.count(*)
      FROM private.accounting_entries AS e
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < p_before
       AND i.posted_gift_id IN (
         SELECT l.posted_gift_id
           FROM public.posted_gift_entries AS l
          WHERE l.tenant_id = p_tenant_id
          GROUP BY l.posted_gift_id
         HAVING pg_catalog.sum(l.amount_delta_cents) FILTER (
                  WHERE l.entry_kind IN ('refund_reversal', 'refund_reinstatement',
                                         'dispute_reversal', 'dispute_reinstatement')) < 0
             OR pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
          UNION ALL
         SELECT s.posted_gift_id
           FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = p_tenant_id
            AND s.action <> 'anonymity_correction'
          UNION ALL
         SELECT f.posted_gift_id
           FROM public.contribution_dating_facts AS f
          WHERE f.tenant_id = p_tenant_id
            AND f.revision > 1)
  );
END;
$$;

ALTER FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE) IS
  'How many gifts with an entry dated before a day had money go back, or were voided, written off or corrected by staff, which the books do not record yet. Each counts once. A refund that failed, a dispute that was won and a gift only shown as anonymous do not count (AL-3702).';

CREATE FUNCTION private.accounting_report_figures(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_first_month DATE,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_report JSONB;
BEGIN
  WITH entry AS MATERIALIZED (
    SELECT e.id, e.entry_date, e.posted_at
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < p_last_month + INTERVAL '1 month'
  ),
  held AS (
    SELECT l.account_id, l.fund_id, l.donor_restriction, l.expense_function,
           COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
             FILTER (WHERE e.entry_date < p_first_month), 0) AS before,
           COALESCE(pg_catalog.sum(l.debit_amount)
             FILTER (WHERE e.entry_date >= p_first_month), 0) AS debits,
           COALESCE(pg_catalog.sum(l.credit_amount)
             FILTER (WHERE e.entry_date >= p_first_month), 0) AS credits
      FROM entry AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = p_tenant_id AND l.entry_id = e.id
     GROUP BY l.account_id, l.fund_id, l.donor_restriction, l.expense_function
  ),
  figure AS MATERIALIZED (
    SELECT h.* FROM held AS h
     WHERE h.before <> 0 OR h.debits <> 0 OR h.credits <> 0
  )
  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'period_revision', (
             SELECT COALESCE(pg_catalog.max(c.sequence), 0)
               FROM private.accounting_period_changes AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.legal_entity_id = p_legal_entity_id
                AND c.native_preparation = p_native_preparation
           ),
           'first_month', p_first_month,
           'last_month', p_last_month,
           'mark', pg_catalog.jsonb_build_object(
             'entry_id', (
               SELECT e.id FROM entry AS e ORDER BY e.posted_at DESC, e.id DESC LIMIT 1),
             'entries', (SELECT pg_catalog.count(*) FROM entry)
           ),
           'cash_definition', COALESCE((
             SELECT v.content::JSONB #>> '{choices,native_books,cash_definition}'
               FROM private.accounting_policy_in_force(
                 p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v
           ), 'not_decided'),
           'roles', (
             SELECT pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'account_role', r.account_role,
                        'account_class', r.account_class)
                      ORDER BY r.place)
               FROM private.accounting_account_roles() AS r
           ),
           'accounts', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'account_id', a.account_id,
                        'account_role', a.account_role,
                        'number', a.number,
                        'name', a.name,
                        'retired', a.retired_at IS NOT NULL)
                      ORDER BY a.number COLLATE "C"), '[]'::JSONB)
               FROM private.accounting_accounts AS a
              WHERE a.tenant_id = p_tenant_id
                AND a.legal_entity_id = p_legal_entity_id
                AND a.native_preparation = p_native_preparation
           ),
           'funds', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'fund_id', u.fund_id,
                        'name', f.name,
                        'closed', c.is_active IS FALSE)
                      ORDER BY pg_catalog.lower(f.name), u.fund_id), '[]'::JSONB)
               FROM (SELECT DISTINCT g.fund_id FROM figure AS g) AS u
               LEFT JOIN public.funds AS c
                 ON c.tenant_id = p_tenant_id
                AND c.legal_entity_id = p_legal_entity_id
                AND c.id = u.fund_id
               LEFT JOIN public.funds AS f
                 ON f.tenant_id = p_tenant_id
                AND f.legal_entity_id = p_legal_entity_id
                AND f.id = u.fund_id
                AND f.fund_kind <> 'missionary'
           ),
           'designations', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'designation_id', d.designation_id,
                        'name', d.name,
                        'amount', d.amount_cents)
                      ORDER BY pg_catalog.lower(d.name), d.designation_id), '[]'::JSONB)
               FROM private.accounting_designations_on(
                 p_tenant_id, p_legal_entity_id, p_native_preparation,
                 (p_last_month + INTERVAL '1 month' - INTERVAL '1 day')::DATE) AS d
           ),
           'figures', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'account_id', g.account_id,
                        'fund_id', g.fund_id,
                        'donor_restriction', g.donor_restriction,
                        'expense_function', g.expense_function,
                        'before', g.before,
                        'debits', g.debits,
                        'credits', g.credits)), '[]'::JSONB)
               FROM figure AS g
           ))
    INTO v_report;

  RETURN v_report;
END;
$$;

ALTER FUNCTION private.accounting_report_figures(
  UUID, UUID, BIGINT, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_report_figures(
  UUID, UUID, BIGINT, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_report_figures(
  UUID, UUID, BIGINT, DATE, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_report_figures(
  UUID, UUID, BIGINT, DATE, DATE) IS
  'The figures of a report of books kept in Asym, with the mark, the accounts, the Funds and the number of the last period change, all from one statement. It reads as the role that calls it. A Fund that serves one worker comes back without its name (AL-3702).';

CREATE FUNCTION private.accounting_report_figure_lines(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_last_month DATE,
  p_mark_entry_id UUID,
  p_mark_entries BIGINT,
  p_first_day DATE,
  p_last_day DATE,
  p_chart_roles TEXT[],
  p_chart_entry_id UUID,
  p_fund_id UUID,
  p_donor_restriction TEXT,
  p_expense_function TEXT,
  p_after_entry_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_mark RECORD;
  v_after RECORD;
  v_answer JSONB;
BEGIN
  SELECT e.posted_at, e.id INTO v_mark
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.legal_entity_id = p_legal_entity_id
     AND e.native_preparation = p_native_preparation
     AND e.id = p_mark_entry_id;

  SELECT e.entry_date, e.posted_at, e.id INTO v_after
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.legal_entity_id = p_legal_entity_id
     AND e.native_preparation = p_native_preparation
     AND e.id = p_after_entry_id;

  IF p_after_entry_id IS NOT NULL AND v_after.id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
  END IF;

  WITH dated AS MATERIALIZED (
    SELECT e.id, e.entry_date, e.posted_at, e.origin, e.entry_kind, e.correction,
           ((e.posted_at, e.id) <= (v_mark.posted_at, v_mark.id)) IS TRUE AS held
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < p_last_month + INTERVAL '1 month'
  ),
  behind AS MATERIALIZED (
    SELECT e.id, e.entry_date, e.posted_at, e.origin, e.entry_kind, e.correction,
           l.ordinal, l.account_id, l.debit_amount, l.credit_amount, l.fund_id,
           l.donor_restriction, l.expense_function
      FROM dated AS e
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = p_tenant_id AND l.entry_id = e.id
     WHERE e.held
       AND (p_first_day IS NULL OR e.entry_date >= p_first_day)
       AND (p_last_day IS NULL OR e.entry_date <= p_last_day)
       AND (p_chart_roles IS NULL OR l.account_role = ANY (p_chart_roles))
       AND (p_chart_entry_id IS NULL OR l.account_id = p_chart_entry_id)
       AND (p_fund_id IS NULL OR l.fund_id = p_fund_id)
       AND (p_donor_restriction IS NULL OR l.donor_restriction = p_donor_restriction)
       AND (p_expense_function IS NULL OR l.expense_function = p_expense_function)
  ),
  page AS (
    SELECT b.*
      FROM behind AS b
     WHERE p_after_entry_id IS NULL
        OR (b.entry_date, b.posted_at, b.id, -b.ordinal)
             < (v_after.entry_date, v_after.posted_at, v_after.id,
                -COALESCE(p_after_ordinal, 0))
     ORDER BY b.entry_date DESC, b.posted_at DESC, b.id DESC, b.ordinal
     LIMIT 51
  ),
  counted AS (
    SELECT pg_catalog.count(*) AS entries,
           pg_catalog.count(*) FILTER (WHERE d.held) AS held
      FROM dated AS d
  ),
  shown AS (
    SELECT p.*, pg_catalog.row_number() OVER (
             ORDER BY p.entry_date DESC, p.posted_at DESC, p.id DESC, p.ordinal) AS place
      FROM page AS p
  )
  SELECT CASE WHEN n.held IS DISTINCT FROM p_mark_entries THEN
           pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'report_changed')
         ELSE pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', p_tenant_id,
           'legal_entity_id', p_legal_entity_id,
           'newer', n.entries - n.held,
           'count', (SELECT pg_catalog.count(*) FROM behind),
           'debits', (SELECT COALESCE(pg_catalog.sum(b.debit_amount), 0) FROM behind AS b),
           'credits', (SELECT COALESCE(pg_catalog.sum(b.credit_amount), 0) FROM behind AS b),
           'more', (SELECT pg_catalog.count(*) FROM shown) > 50,
           'lines', (
             SELECT COALESCE(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'entry_id', s.id,
                        'ordinal', s.ordinal,
                        'entry_date', s.entry_date,
                        'entry_kind', s.entry_kind,
                        'origin', s.origin,
                        'correction', s.correction,
                        'account_id', s.account_id,
                        'account_number', a.number,
                        'account_name', a.name,
                        'fund_id', s.fund_id,
                        'fund_name', f.name,
                        'donor_restriction', s.donor_restriction,
                        'expense_function', s.expense_function,
                        'debit_amount', s.debit_amount,
                        'credit_amount', s.credit_amount
                      ) ORDER BY s.place), '[]'::JSONB)
               FROM shown AS s
               JOIN private.accounting_accounts AS a
                 ON a.tenant_id = p_tenant_id AND a.account_id = s.account_id
               LEFT JOIN public.funds AS f
                 ON f.tenant_id = p_tenant_id
                AND f.legal_entity_id = p_legal_entity_id
                AND f.id = s.fund_id
                AND f.fund_kind <> 'missionary'
              WHERE s.place <= 50
           )
         ) END
    INTO v_answer
    FROM counted AS n;

  RETURN v_answer;
END;
$$;

ALTER FUNCTION private.accounting_report_figure_lines(
  UUID, UUID, BIGINT, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_report_figure_lines(
  UUID, UUID, BIGINT, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_report_figure_lines(
  UUID, UUID, BIGINT, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_report_figure_lines(
  UUID, UUID, BIGINT, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER) IS
  'The lines behind one figure of a report, fifty at a time, with the total of them all. It reads as the role that calls it. A Fund that serves one worker comes back without its name (AL-3702).';

CREATE FUNCTION private.accounting_terms_not_decided(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_before DATE
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RETURN (
    WITH waiting AS (
      SELECT s.fund_id, s.terms_key,
             (SELECT COALESCE(pg_catalog.sum((w.money ->> 'gifts')::BIGINT), 0)
                FROM pg_catalog.jsonb_array_elements(s.waiting) AS w(money)) AS gifts,
             d.since
        FROM (VALUES (p_from, TRUE), (p_before, FALSE)) AS d(day, since)
       CROSS JOIN LATERAL private.accounting_terms_sets(
         p_tenant_id, p_legal_entity_id, d.day) AS s
    )
    SELECT pg_catalog.jsonb_build_object(
             'terms_not_decided', pg_catalog.count(*) FILTER (WHERE u.terms_key IS NOT NULL),
             'gifts_without_terms', COALESCE(
               pg_catalog.sum(u.gifts) FILTER (WHERE u.terms_key IS NULL), 0))
      FROM (
        SELECT w.fund_id, w.terms_key,
               pg_catalog.sum(CASE WHEN w.since THEN w.gifts ELSE -w.gifts END) AS gifts
          FROM waiting AS w
         WHERE NOT EXISTS (
           SELECT 1 FROM private.accounting_terms_decisions AS t
            WHERE t.tenant_id = p_tenant_id
              AND t.legal_entity_id = p_legal_entity_id
              AND t.fund_id = w.fund_id
              AND t.terms_key = w.terms_key)
         GROUP BY w.fund_id, w.terms_key
        HAVING pg_catalog.sum(CASE WHEN w.since THEN w.gifts ELSE -w.gifts END) > 0
      ) AS u
  );
END;
$$;

ALTER FUNCTION private.accounting_terms_not_decided(
  UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_terms_not_decided(
  UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_not_decided(
  UUID, UUID, DATE, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_terms_not_decided(
  UUID, UUID, DATE, DATE) IS
  'For the gifts in the days from one until before another: how many sets of donors'' terms have no decision yet on how to book them, and how many gifts belong to no set, so that nobody can decide them. It reads as the role that calls it and returns two counts (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_report(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_first_month DATE,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_opening DATE;
  v_today DATE;
  v_revision BIGINT;
  v_months JSONB;
  v_first DATE;
  v_last DATE;
  v_year DATE;
  v_scope JSONB;
  v_report JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = v_books.native_preparation;

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  LOOP
    SELECT COALESCE(pg_catalog.max(c.sequence), 0) INTO v_revision
      FROM private.accounting_period_changes AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.legal_entity_id = v_entity
       AND c.native_preparation = v_books.native_preparation;

    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'period_start', m.period_start,
               'period_end', m.period_end,
               'fiscal_year_start', m.fiscal_year_start,
               'state', m.state,
               'out_of_date', m.out_of_date
             ) ORDER BY m.period_start), '[]'::JSONB),
           COALESCE(p_last_month,
                    pg_catalog.max(m.period_start) FILTER (WHERE m.period_end < v_today),
                    pg_catalog.max(m.period_start))
      INTO v_months, v_last
      FROM private.native_periods(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today) AS m
     WHERE m.period_start <= v_today;

    v_scope := pg_catalog.jsonb_build_object(
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'opening_date', v_opening,
      'months', v_months);

    IF v_last IS NULL OR v_last < v_opening OR p_first_month < v_opening THEN
      RETURN v_scope OPERATOR(pg_catalog.||)
        pg_catalog.jsonb_build_object('outcome', 'before_opening');
    END IF;

    SELECT m.fiscal_year_start INTO v_year
      FROM pg_catalog.jsonb_to_recordset(v_months)
             AS m(period_start DATE, fiscal_year_start DATE)
     WHERE m.period_start = v_last;

    v_first := COALESCE(p_first_month, v_year);

    IF v_year IS NULL OR NOT EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_to_recordset(v_months) AS m(period_start DATE)
       WHERE m.period_start = v_first
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown');
    ELSIF v_first < v_year OR v_first > v_last THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'months_not_in_one_year');
    END IF;

    v_report := private.accounting_report_figures(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_first, v_last);

    EXIT WHEN (v_report ->> 'period_revision')::BIGINT = v_revision;
  END LOOP;

  RETURN v_scope OPERATOR(pg_catalog.||) v_report OPERATOR(pg_catalog.-) 'period_revision';
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_report(UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_report(UUID, UUID, DATE, DATE)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_report_lines(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_last_month DATE,
  p_mark_entry_id UUID,
  p_mark_entries BIGINT,
  p_first_day DATE,
  p_last_day DATE,
  p_chart_roles TEXT[],
  p_chart_entry_id UUID,
  p_fund_id UUID,
  p_donor_restriction TEXT,
  p_expense_function TEXT,
  p_after_entry_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  IF (p_chart_entry_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM private.accounting_accounts AS a
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND a.native_preparation = v_books.native_preparation
           AND a.account_id = p_chart_entry_id))
     OR (p_fund_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.funds AS f
         WHERE f.tenant_id = v_ctx.tenant_id
           AND f.legal_entity_id = v_entity
           AND f.id = p_fund_id)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'figure_unknown');
  END IF;

  RETURN private.accounting_report_figure_lines(
    v_ctx.tenant_id, v_entity, v_books.native_preparation, p_last_month,
    p_mark_entry_id, p_mark_entries, p_first_day, p_last_day, p_chart_roles,
    p_chart_entry_id, p_fund_id, p_donor_restriction, p_expense_function,
    p_after_entry_id, p_after_ordinal);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_report_gaps(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_opening DATE;
  v_before DATE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = v_books.native_preparation;

  v_before := (pg_catalog.date_trunc('month', p_last_month::TIMESTAMP)
               + INTERVAL '1 month')::DATE;

  IF (v_before > v_opening AND v_before <= (
        SELECT pg_catalog.max(m.period_end) + 1
          FROM private.native_periods(
            v_ctx.tenant_id, v_entity, v_books.native_preparation,
            (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::DATE) AS m
      )) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'month_unknown');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'entries', (
      SELECT pg_catalog.count(*)
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND e.entry_date < v_before
    ),
    'opening_recorded', EXISTS (
      SELECT 1
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND e.entry_date < v_before
         AND e.origin = 'opening'
    ),
    'gifts_not_released', private.accounting_gifts_not_released(
      v_ctx.tenant_id, v_entity, v_opening, v_before),
    'gifts_changed', private.accounting_posted_gifts_changed(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_before),
    'shared_cost_months', (
      SELECT pg_catalog.count(*)
        FROM pg_catalog.generate_series(
          v_opening::TIMESTAMP, v_before - INTERVAL '1 month', INTERVAL '1 month') AS m(starts)
       WHERE EXISTS (
         SELECT 1 FROM private.native_shared_cost_left(
           v_ctx.tenant_id, v_entity, v_books.native_preparation, m.starts::DATE))
    ),
    'activity_location', COALESCE((
      SELECT v.content::JSONB #>> '{choices,native_books,foreign_activity_location}'
        FROM private.accounting_policy_in_force(
          v_ctx.tenant_id, v_entity, 'posted_contributions') AS v
    ), 'not_decided')
  ) OPERATOR(pg_catalog.||) private.accounting_terms_not_decided(
    v_ctx.tenant_id, v_entity, v_opening, v_before);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_report_gaps(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_report_gaps(UUID, UUID, DATE)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_report(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_first_month DATE,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_report(
    p_tenant_id, p_legal_entity_id, p_first_month, p_last_month);
$$;

ALTER FUNCTION public.read_accounting_report(UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_report(UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_report(UUID, UUID, DATE, DATE) TO authenticated;

COMMENT ON FUNCTION public.read_accounting_report(UUID, UUID, DATE, DATE) IS
  'The figures of the reports of books kept in Asym for whole months, read in one statement, with the mark of the last entry they hold and the state of each month. No donor and no worker is named: a Fund that serves one worker comes back without its name (AL-3702).';

CREATE FUNCTION public.read_accounting_report_lines(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_last_month DATE,
  p_mark_entry_id UUID,
  p_mark_entries BIGINT,
  p_first_day DATE,
  p_last_day DATE,
  p_chart_roles TEXT[],
  p_chart_entry_id UUID,
  p_fund_id UUID,
  p_donor_restriction TEXT,
  p_expense_function TEXT,
  p_after_entry_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_report_lines(
    p_tenant_id, p_legal_entity_id, p_last_month, p_mark_entry_id, p_mark_entries,
    p_first_day, p_last_day, p_chart_roles, p_chart_entry_id, p_fund_id,
    p_donor_restriction, p_expense_function, p_after_entry_id, p_after_ordinal);
$$;

ALTER FUNCTION public.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER)
  OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER)
  TO authenticated;

COMMENT ON FUNCTION public.read_accounting_report_lines(
  UUID, UUID, DATE, UUID, BIGINT, DATE, DATE, TEXT[], UUID, UUID, TEXT, TEXT, UUID, INTEGER) IS
  'The lines behind one figure of a report, fifty at a time, with the total of them all. The mark of the report decides which entries count; if it can''t, the answer is report_changed. No donor and no worker is named, no reason is given, and a Fund that serves one worker comes back without its name (AL-3702).';

CREATE FUNCTION public.read_accounting_report_gaps(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_last_month DATE
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_report_gaps(p_tenant_id, p_legal_entity_id, p_last_month);
$$;

ALTER FUNCTION public.read_accounting_report_gaps(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_report_gaps(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_report_gaps(UUID, UUID, DATE) TO authenticated;

COMMENT ON FUNCTION public.read_accounting_report_gaps(UUID, UUID, DATE) IS
  'What Asym knows to be missing or unfinished in the books up to the end of a month, as counts. Nothing in it says the books are complete, and nobody is named (AL-3702).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
