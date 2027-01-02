-- LOCK-REVIEWED: issue=AL-3702 The ledger is still behind native_books_can_start. The new nullable column needs no rewrite. Its partial index and foreign key cover no live loans.
-- AL-3702. A Fund lends to another Fund and gets the money back.
--
-- 1. The authorization and the transfer are one act. Its id is also the loan id.
--    Only a balance already in the opening needs a separate amount. The balance
--    still open is always that amount plus the signed lines due from the borrower.
-- 2. Keep the existing posting, preview, locks, reversal, reconciliation and audit.
--    A loan uses the two interfund accounts instead of the transfer account.
--    The deferred check and the restore check ask the same question of its lines.
-- 3. Donors' restrictions stay in the lending Fund. Its claim replaces the cash.
--    A repayment can use borrowed cash but must leave restricted money alone.
--
-- Locks. ALTER TABLE takes ACCESS EXCLUSIVE on accounting_entries. Posting and
-- pairing an opening use the existing exclusive accounting_books lock.
-- Recovery. A failed transaction can run again unchanged. After commit a second
-- run stops at CREATE TABLE with 42P07. Check whether the file has committed:
-- SELECT to_regclass('private.accounting_fund_loans') IS NOT NULL;
-- Down: rollback_20270358101200_al3702_fund_loans.sql refuses while a loan exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_fund_loans (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  id UUID NOT NULL,
  lender_id UUID NOT NULL,
  borrower_id UUID NOT NULL,
  due_on DATE,
  opening_amount BIGINT CHECK (opening_amount > 0),
  reason TEXT NOT NULL CHECK (
    reason ~ '[^[:space:]]' AND reason !~ '[[:cntrl:]]' AND pg_catalog.char_length(reason) <= 500),
  authorized_by UUID NOT NULL,
  authorized_by_assignment_id UUID NOT NULL,
  authorized_at TIMESTAMPTZ NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, native_preparation, id),
  CONSTRAINT accounting_fund_loans_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_fund_loans_pair_check CHECK (lender_id <> borrower_id),
  CONSTRAINT accounting_fund_loans_books_fk FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT,
  CONSTRAINT accounting_fund_loans_lender_fk FOREIGN KEY (tenant_id, lender_id, legal_entity_id)
    REFERENCES public.funds (tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_fund_loans_borrower_fk FOREIGN KEY (tenant_id, borrower_id, legal_entity_id)
    REFERENCES public.funds (tenant_id, id, legal_entity_id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_fund_loans OWNER TO postgres;
ALTER TABLE private.accounting_fund_loans ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_fund_loans FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_fund_loans
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_fund_loans TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_fund_loans
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_fund_loans_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_fund_loans
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_fund_loans ENABLE ALWAYS TRIGGER accounting_fund_loans_no_mutate;
CREATE TRIGGER accounting_fund_loans_no_truncate
  BEFORE TRUNCATE ON private.accounting_fund_loans
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_fund_loans ENABLE ALWAYS TRIGGER accounting_fund_loans_no_truncate;
CREATE TRIGGER accounting_fund_loans_wait_for_check
  BEFORE INSERT ON private.accounting_fund_loans
  FOR EACH ROW EXECUTE FUNCTION private.accounting_books_wait_for_check();
ALTER TABLE private.accounting_fund_loans ENABLE ALWAYS TRIGGER accounting_fund_loans_wait_for_check;

COMMENT ON TABLE private.accounting_fund_loans IS
  'One authorization for one loan. Only a loan already in the opening has an opening_amount. AL-3702.';

ALTER TABLE private.accounting_entries
  ADD COLUMN loan_id UUID,
  ADD CONSTRAINT accounting_entries_loan_fk FOREIGN KEY (tenant_id, legal_entity_id, native_preparation, loan_id)
    REFERENCES private.accounting_fund_loans (tenant_id, legal_entity_id, native_preparation, id) ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_entries_loan_check CHECK (loan_id IS NULL OR origin = 'fund_transfer');

GRANT SELECT (loan_id) ON TABLE private.accounting_entries TO tenant_guard;

CREATE INDEX accounting_entries_loan_idx ON private.accounting_entries (tenant_id, loan_id, entry_date)
  WHERE loan_id IS NOT NULL;

-- One shortfall cannot cancel another restriction. Receivables cover restrictions only
-- after covering the Fund's own money. Conditions and debts always need cash.
-- A restriction that moves leaves the other restrictions free of unpaid fees.
CREATE FUNCTION private.native_fund_cash(
  p_entry private.accounting_entries, p_fund_id UUID, p_moving TEXT DEFAULT NULL
)
RETURNS TABLE (day DATE, cash NUMERIC, held NUMERIC, owed NUMERIC, restricted NUMERIC)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH changes AS (
    SELECT e.entry_date AS day,
           CASE
             WHEN l.account_role IN ('bank', 'undeposited_funds', 'processor_clearing', 'payout_in_transit')
               THEN 'cash'
             WHEN l.account_role IN ('processor_fee', 'dispute_fee') THEN 'fees'
             -- What a Fund still owes outside, or only wrote down, has cost it no money.
             WHEN l.account_role IN ('payable', 'accrued_expense', 'organization_card', 'other_liability')
               THEN 'debt:' || l.account_id::TEXT
             WHEN l.account_role = 'other_asset' THEN 'asset:' || l.account_id::TEXT
             WHEN l.account_role IN ('property_and_equipment', 'accumulated_depreciation')
               THEN 'asset:equipment'
             -- Keep a dated release in the fee calculation even when these terms are moving.
             WHEN l.account_role = 'release_from_restriction' AND l.restriction_key = p_moving
               THEN 'released'
             WHEN l.account_role = 'due_from_other_funds'
               THEN 'receivable'
             WHEN l.account_role IN ('conditional_gift_liability', 'agent_gift_liability', 'due_to_other_funds')
               THEN l.account_role
             WHEN l.donor_restriction = 'without_donor_restrictions' THEN 'own'
             WHEN l.restriction_key IS NOT NULL AND l.restriction_key IS DISTINCT FROM p_moving
               THEN 'terms:' || l.restriction_key
           END AS need,
           pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS amount,
           pg_catalog.sum(CASE
             WHEN l.donor_restriction = 'without_donor_restrictions' AND l.account_role IN (
                    'processor_fee', 'dispute_fee', 'contribution_income', 'refund',
                    'dispute', 'other_income', 'fund_transfer', 'net_assets_without_donor_restrictions')
               THEN COALESCE(l.credit_amount, -l.debit_amount)
             -- Count the dated evidence line, never the shared credit or an expense or asset.
             WHEN l.account_role = 'release_from_restriction' AND l.evidence_on IS NOT NULL
                  AND l.evidence_entry_id IS NULL AND l.donor_restriction = 'with_donor_restrictions'
               THEN COALESCE(l.debit_amount, -l.credit_amount)
           END) FILTER (WHERE p_moving IS NOT NULL) AS towards_fees
      FROM private.accounting_entry_lines AS l
      JOIN private.accounting_entries AS e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
     WHERE l.tenant_id = (p_entry).tenant_id AND l.fund_id = p_fund_id
       AND e.legal_entity_id = (p_entry).legal_entity_id
       AND e.native_preparation = (p_entry).native_preparation
     GROUP BY 1, 2
    UNION ALL
    SELECT (p_entry).entry_date, 'cash', 0, 0
  ), balances AS (
    SELECT c.day, c.need,
           pg_catalog.sum(c.amount) OVER (PARTITION BY c.need ORDER BY c.day) AS amount,
           GREATEST(0, -pg_catalog.sum(c.towards_fees) OVER (ORDER BY c.day)) AS unpaid
      FROM changes AS c WHERE c.need IS NOT NULL
  ), daily AS (
    SELECT b.day, b.need, b.unpaid,
           CASE WHEN b.need IN ('cash', 'receivable') THEN -b.amount
                WHEN b.need IN ('own', 'fees') THEN b.amount
                ELSE GREATEST(0, b.amount) END AS balance
      FROM balances AS b
  ), steps AS (
    SELECT d.day, d.need, d.unpaid,
           d.balance - pg_catalog.lag(d.balance, 1, 0::NUMERIC)
             OVER (PARTITION BY d.need ORDER BY d.day) AS delta
      FROM daily AS d
  ), totals AS (
    SELECT s.day, s.unpaid,
           pg_catalog.sum(CASE WHEN s.need = 'cash' THEN s.delta ELSE 0 END) OVER days AS cash,
           pg_catalog.sum(CASE WHEN s.need IN ('conditional_gift_liability', 'agent_gift_liability')
                               THEN s.delta ELSE 0 END) OVER days AS held,
           pg_catalog.sum(CASE WHEN s.need = 'due_to_other_funds' THEN s.delta ELSE 0 END) OVER days AS owed,
           pg_catalog.sum(CASE WHEN s.need LIKE 'terms:%' THEN s.delta ELSE 0 END) OVER days AS restricted,
           pg_catalog.sum(CASE WHEN s.need = 'receivable' THEN s.delta ELSE 0 END) OVER days AS claims,
           pg_catalog.sum(CASE WHEN s.need IN ('own', 'fees')
                                 OR s.need LIKE 'debt:%' OR s.need LIKE 'asset:%'
                               THEN s.delta ELSE 0 END) OVER days AS own,
           pg_catalog.sum(CASE WHEN s.need = 'fees' THEN -s.delta ELSE 0 END) OVER days AS fees
      FROM steps AS s WINDOW days AS (ORDER BY s.day)
  )
  SELECT DISTINCT t.day, t.cash, t.held, t.owed, GREATEST(
           0, t.restricted - GREATEST(0, t.claims - GREATEST(0, t.own))
             - LEAST(GREATEST(0, t.fees), GREATEST(0, t.unpaid)))
    FROM totals AS t WHERE t.day >= (p_entry).entry_date;
$$;
REVOKE ALL ON FUNCTION private.native_fund_cash(private.accounting_entries, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_fund_cash(private.accounting_entries, UUID, TEXT) TO tenant_guard;
COMMENT ON FUNCTION private.native_fund_cash(private.accounting_entries, UUID, TEXT) IS
  'Cash, conditions and money held for others, debt and donor restrictions that need cash each day (AL-3702).';

CREATE FUNCTION private.native_loan_restricted(p_entry private.accounting_entries, p_lines JSONB)
RETURNS BIGINT
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.max(GREATEST(0,
           LEAST((p_entry).amount / 2, d.cash - d.held - d.owed)
           - GREATEST(0, d.cash - d.held - d.owed - d.restricted)))::BIGINT
    FROM private.native_fund_cash(p_entry, (p_lines #>> '{0,fund_id}')::UUID) AS d;
$$;
REVOKE ALL ON FUNCTION private.native_loan_restricted(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_loan_restricted(private.accounting_entries, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.native_loan_restricted(private.accounting_entries, JSONB) IS
  'Largest restricted part of the proposed loan on that day or any later day (AL-3702).';

CREATE FUNCTION private.native_unpaired_loans(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT
)
RETURNS TABLE (fund_id UUID, side TEXT, amount BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH parts AS (
    SELECT l.fund_id,
           CASE l.account_role WHEN 'due_from_other_funds' THEN 'lender' ELSE 'borrower' END AS side,
           CASE l.account_role WHEN 'due_from_other_funds' THEN COALESCE(l.debit_amount, -l.credit_amount)
                ELSE COALESCE(l.credit_amount, -l.debit_amount) END AS cents
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE e.tenant_id = p_tenant_id AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation AND e.origin = 'opening'
       AND l.account_role IN ('due_from_other_funds', 'due_to_other_funds')
    UNION ALL
    SELECT s.fund_id, s.side, -a.opening_amount
      FROM private.accounting_fund_loans AS a
     CROSS JOIN LATERAL (VALUES ('lender', a.lender_id), ('borrower', a.borrower_id)) AS s(side, fund_id)
     WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
       AND a.native_preparation = p_native_preparation AND a.opening_amount IS NOT NULL
  )
  SELECT p.fund_id, p.side, pg_catalog.sum(p.cents)::BIGINT FROM parts AS p
   GROUP BY p.fund_id, p.side HAVING pg_catalog.sum(p.cents) <> 0;
$$;
REVOKE ALL ON FUNCTION private.native_unpaired_loans(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_unpaired_loans(UUID, UUID, BIGINT) TO tenant_guard;
COMMENT ON FUNCTION private.native_unpaired_loans(UUID, UUID, BIGINT) IS
  'What remains on each side of the opening after pairing the Funds. Repayments never free room here (AL-3702).';

CREATE FUNCTION private.native_fund_loan_holds(p_loan private.accounting_fund_loans)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT (
    SELECT pg_catalog.count(*) FROM public.funds AS f
     WHERE f.tenant_id = (p_loan).tenant_id AND f.legal_entity_id = (p_loan).legal_entity_id
       AND f.id IN ((p_loan).lender_id, (p_loan).borrower_id)
       AND f.fund_kind <> 'missionary'
  ) = 2 AND CASE WHEN (p_loan).opening_amount IS NULL THEN EXISTS (
    SELECT 1 FROM private.accounting_entries AS e
     WHERE e.tenant_id = (p_loan).tenant_id AND e.legal_entity_id = (p_loan).legal_entity_id
       AND e.native_preparation = (p_loan).native_preparation
       AND e.id = (p_loan).id AND e.loan_id = (p_loan).id
  ) ELSE NOT EXISTS (
    SELECT 1 FROM private.native_unpaired_loans(
      (p_loan).tenant_id, (p_loan).legal_entity_id, (p_loan).native_preparation) AS u
     WHERE u.fund_id IN ((p_loan).lender_id, (p_loan).borrower_id) AND u.amount < 0
  ) END AND NOT EXISTS (
    SELECT 1
      FROM (
        SELECT pg_catalog.sum(d.cents) OVER (ORDER BY d.day) AS outstanding
          FROM (
            SELECT e.entry_date AS day, COALESCE(l.debit_amount, -l.credit_amount) AS cents
              FROM private.accounting_entries AS e
              JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
             WHERE e.tenant_id = (p_loan).tenant_id AND e.legal_entity_id = (p_loan).legal_entity_id
               AND e.native_preparation = (p_loan).native_preparation
               AND e.loan_id = (p_loan).id AND l.account_role = 'due_from_other_funds'
            UNION ALL
            SELECT o.entry_date, (p_loan).opening_amount
              FROM private.accounting_entries AS o
             WHERE (p_loan).opening_amount IS NOT NULL AND o.origin = 'opening'
               AND o.tenant_id = (p_loan).tenant_id AND o.legal_entity_id = (p_loan).legal_entity_id
               AND o.native_preparation = (p_loan).native_preparation
          ) AS d
      ) AS balances
     WHERE balances.outstanding < 0
  );
$$;
REVOKE ALL ON FUNCTION private.native_fund_loan_holds(private.accounting_fund_loans)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.native_fund_loan_holds(private.accounting_fund_loans) IS
  'At commit and after restore, both Funds can take entries and the loan has a funded start and a nonnegative daily balance (AL-3702).';

CREATE FUNCTION private.accounting_fund_loan_complete()
RETURNS TRIGGER
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF private.native_fund_loan_holds(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_fund_loan_invalid' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_fund_loan_complete()
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_fund_loan_complete() IS
  'Check the authorization once the advance and its lines are on the books (AL-3702).';

CREATE CONSTRAINT TRIGGER accounting_fund_loans_complete
  AFTER INSERT ON private.accounting_fund_loans DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.accounting_fund_loan_complete();
ALTER TABLE private.accounting_fund_loans ENABLE ALWAYS TRIGGER accounting_fund_loans_complete;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_fund_loans(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_preparation BIGINT;
  v_today DATE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT b.native_preparation, (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_preparation, v_today
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity) AS b
    JOIN public.legal_entities AS le ON le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  RETURN (
    WITH unpaired AS MATERIALIZED (
      SELECT u.*, f.name, pg_catalog.count(*) OVER (PARTITION BY u.side) AS number
        FROM private.native_unpaired_loans(v_ctx.tenant_id, v_entity, v_preparation) AS u
        JOIN public.funds AS f ON f.tenant_id = v_ctx.tenant_id AND f.id = u.fund_id
         AND f.legal_entity_id = v_entity AND f.fund_kind <> 'missionary'
       WHERE u.amount > 0
    ), amounts AS (
      SELECT e.loan_id, pg_catalog.sum(l.debit_amount) FILTER (WHERE e.id = e.loan_id) AS lent,
             pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS net,
             pg_catalog.bool_or(e.corrects_entry_id = e.loan_id) AS undone,
             pg_catalog.jsonb_agg(e.id ORDER BY e.entry_date, e.posted_at, e.id) AS ids
        FROM private.accounting_entries AS e
        JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
       WHERE e.tenant_id = v_ctx.tenant_id AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_preparation AND e.loan_id IS NOT NULL
         AND l.account_role = 'due_from_other_funds'
       GROUP BY e.loan_id
    ), loans AS (
      SELECT a.id AS loan_id, a.lender_id, a.borrower_id, f.name AS lender, t.name AS borrower,
             a.due_on, COALESCE(a.opening_amount, s.lent) AS lent,
             COALESCE(a.opening_amount, 0) + COALESCE(s.net, 0) AS open,
             COALESCE(s.ids, '[]'::JSONB) AS entry_ids, a.opening_amount IS NOT NULL AS from_opening
        FROM private.accounting_fund_loans AS a
        JOIN public.funds AS f ON f.tenant_id = a.tenant_id AND f.id = a.lender_id
         AND f.legal_entity_id = a.legal_entity_id AND f.fund_kind <> 'missionary'
        JOIN public.funds AS t ON t.tenant_id = a.tenant_id AND t.id = a.borrower_id
         AND t.legal_entity_id = a.legal_entity_id AND t.fund_kind <> 'missionary'
        LEFT JOIN amounts AS s ON s.loan_id = a.id
       WHERE a.tenant_id = v_ctx.tenant_id AND a.legal_entity_id = v_entity
         AND a.native_preparation = v_preparation AND s.undone IS NOT TRUE
    )
    SELECT pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_ctx.tenant_id, 'legal_entity_id', v_entity,
      'opening_entry_id', (
        SELECT e.id FROM private.accounting_entries AS e
         WHERE e.tenant_id = v_ctx.tenant_id AND e.legal_entity_id = v_entity
           AND e.native_preparation = v_preparation AND e.origin = 'opening'),
      'loans', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) || pg_catalog.jsonb_build_object(
                 'paid', l.lent - l.open, 'late', l.open > 0 AND (l.due_on < v_today) IS TRUE)
                 ORDER BY l.open = 0, l.due_on, l.loan_id) FROM loans AS l), '[]'::JSONB),
      'unpaired', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(u) - 'number' ORDER BY u.side, u.fund_id)
          FROM unpaired AS u), '[]'::JSONB),
      'suggestions', COALESCE((
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'lender_id', a.fund_id, 'borrower_id', b.fund_id, 'amount', LEAST(a.amount, b.amount))
                 ORDER BY a.fund_id, b.fund_id)
          FROM unpaired AS a JOIN unpaired AS b ON a.fund_id <> b.fund_id
         WHERE a.side = 'lender' AND b.side = 'borrower' AND (a.number = 1 OR b.number = 1)
      ), '[]'::JSONB))
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_fund_loans(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_fund_loans(UUID, UUID) TO authenticated;
COMMENT ON FUNCTION tenant_guard.read_fund_loans(UUID, UUID) IS
  'Loans in the current books, including any amounts at the opening still to pair. Reads with accounting.view (AL-3702).';

CREATE FUNCTION tenant_guard.record_opening_fund_loan(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_entry_id UUID,
  p_lender_id UUID, p_borrower_id UUID, p_amount BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_preparation BIGINT;
  v_loan private.accounting_fund_loans;
  v_id UUID;
  v_limit BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 OR p_command_id IS NULL OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'accounting_entry_invalid' USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0));

  SELECT e.legal_entity_id, e.problem INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT e.native_preparation INTO v_preparation
    FROM private.accounting_entries AS e
    JOIN private.accounting_books_state(v_ctx.tenant_id, v_entity) AS b
      ON b.native_preparation = e.native_preparation
   WHERE e.tenant_id = v_ctx.tenant_id AND e.legal_entity_id = v_entity
     AND e.id = p_opening_entry_id AND e.origin = 'opening';
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'loan_opening_unknown');
  END IF;

  SELECT a.* INTO v_loan FROM private.accounting_fund_loans AS a
   WHERE a.tenant_id = v_ctx.tenant_id AND a.command_id = p_command_id;
  IF FOUND THEN
    IF (v_loan.legal_entity_id, v_loan.native_preparation, v_loan.lender_id, v_loan.borrower_id,
        v_loan.opening_amount, v_loan.authorized_by) IS DISTINCT FROM
       (v_entity, v_preparation, p_lender_id, p_borrower_id, p_amount, v_ctx.actor_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'exact_replay', 'loan_id', v_loan.id);
  END IF;

  v_problem := private.native_books_hold(v_ctx.tenant_id, v_entity, v_preparation);
  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  -- Matching reduces the total and each participant's share equally. The other
  -- Funds must still be able to find lenders and borrowers outside themselves.
  WITH remaining AS (
    SELECT u.fund_id,
           COALESCE(pg_catalog.sum(u.amount) FILTER (WHERE u.side = 'lender'), 0) AS lent,
           COALESCE(pg_catalog.sum(u.amount) FILTER (WHERE u.side = 'borrower'), 0) AS owed
      FROM private.native_unpaired_loans(v_ctx.tenant_id, v_entity, v_preparation) AS u
      JOIN public.funds AS f ON f.tenant_id = v_ctx.tenant_id AND f.id = u.fund_id
       AND f.legal_entity_id = v_entity AND f.fund_kind <> 'missionary'
     GROUP BY u.fund_id
  )
  SELECT GREATEST(0, LEAST(
           COALESCE(pg_catalog.max(r.lent) FILTER (WHERE r.fund_id = p_lender_id), 0),
           COALESCE(pg_catalog.max(r.owed) FILTER (WHERE r.fund_id = p_borrower_id), 0),
           pg_catalog.sum(r.lent) - COALESCE(pg_catalog.max(r.lent + r.owed)
             FILTER (WHERE r.fund_id NOT IN (p_lender_id, p_borrower_id)), 0)))
    INTO v_limit
    FROM remaining AS r;

  IF p_lender_id = p_borrower_id THEN
    v_limit := 0;
  END IF;
  IF p_amount > v_limit THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'loan_opening_short', 'amount', v_limit);
  END IF;

  v_id := pg_catalog.gen_random_uuid();
  INSERT INTO private.accounting_fund_loans (
    tenant_id, legal_entity_id, native_preparation, id, lender_id, borrower_id, opening_amount,
    reason, authorized_by, authorized_by_assignment_id, authorized_at, command_id
  ) VALUES (
    v_ctx.tenant_id, v_entity, v_preparation, v_id, p_lender_id, p_borrower_id, p_amount,
    'Loan in the approved opening.', v_ctx.actor_id, v_ctx.assignment_id, pg_catalog.clock_timestamp(), p_command_id
  );
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id, 'accounting_opening_loan_recorded', 'accounting_fund_loan', v_id::TEXT,
    pg_catalog.jsonb_build_object('legal_entity_id', v_entity, 'native_preparation', v_preparation,
      'assignment_id', v_ctx.assignment_id, 'opening_entry_id', p_opening_entry_id,
      'lender_id', p_lender_id, 'borrower_id', p_borrower_id, 'amount', p_amount,
      'command_id', p_command_id, 'correlation_id', p_correlation_id));
  RETURN pg_catalog.jsonb_build_object('outcome', 'applied', 'loan_id', v_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID) TO authenticated;
COMMENT ON FUNCTION tenant_guard.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID) IS
  'Pair two balances already in the opening, without a posting or a new loan. Requires accounting.manage_setup (AL-3702).';

RESET ROLE;

CREATE FUNCTION public.read_fund_loans(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.read_fund_loans(p_tenant_id, p_legal_entity_id);
$$;
REVOKE ALL ON FUNCTION public.read_fund_loans(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_fund_loans(UUID, UUID) TO authenticated;
COMMENT ON FUNCTION public.read_fund_loans(UUID, UUID) IS
  'The doorway to tenant_guard.read_fund_loans (AL-3702).';

CREATE FUNCTION public.record_opening_fund_loan(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_entry_id UUID,
  p_lender_id UUID, p_borrower_id UUID, p_amount BIGINT, p_command_id UUID, p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.record_opening_fund_loan(p_tenant_id, p_legal_entity_id, p_opening_entry_id, p_lender_id, p_borrower_id, p_amount, p_command_id, p_correlation_id);
$$;
REVOKE ALL ON FUNCTION public.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID) TO authenticated;
COMMENT ON FUNCTION public.record_opening_fund_loan(UUID, UUID, UUID, UUID, UUID, BIGINT, UUID, UUID) IS
  'The doorway to tenant_guard.record_opening_fund_loan (AL-3702).';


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
      ('private.native_transfer_entry(jsonb)', 1,
       $old$  v_restriction TEXT;$old$,
       $new$  v_restriction TEXT;
  v_act TEXT := COALESCE(p_transfer ->> 'act', 'transfer');$new$),
      ('private.native_transfer_entry(jsonb)', 2,
       $old$'same_terms'] = '{}'::JSONB$old$,
       $new$'same_terms', 'act', 'loan_id', 'due_on'] = '{}'::JSONB
      AND CASE v_act
        WHEN 'transfer' THEN p_transfer ->> 'loan_id' IS NULL AND p_transfer ->> 'due_on' IS NULL
        WHEN 'loan' THEN p_transfer ->> 'loan_id' IS NULL
          AND (p_transfer ->> 'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') IS NOT FALSE
        WHEN 'repayment' THEN p_transfer ->> 'loan_id' ~ c_uuid AND p_transfer ->> 'due_on' IS NULL
        ELSE FALSE END
      AND (v_act = 'transfer' OR p_transfer ->> 'restriction_key' IS NULL
           AND p_transfer -> 'same_terms' = 'false'::JSONB)$new$),
      ('private.native_transfer_entry(jsonb)', 3,
       $old$v_restriction := CASE$old$,
       $new$v_restriction := CASE WHEN v_act <> 'transfer' THEN 'not_applicable'
   $new$),
      ('private.native_transfer_entry(jsonb)', 4,
       $old$'same_terms', p_transfer -> 'same_terms',$old$,
       $new$'same_terms', p_transfer -> 'same_terms',
    'loan_id', p_transfer -> 'loan_id',
    'due_on', p_transfer -> 'due_on',$new$),
      ('private.native_transfer_entry(jsonb)', 5,
       $old$'account_role', 'fund_transfer',
        'fund_id', p_transfer -> 'from_fund_id',$old$,
       $new$'account_role', CASE v_act WHEN 'loan' THEN 'due_from_other_funds'
          WHEN 'repayment' THEN 'due_to_other_funds' ELSE 'fund_transfer' END,
        'fund_id', p_transfer -> 'from_fund_id',$new$),
      ('private.native_transfer_entry(jsonb)', 6,
       $old$'account_role', 'fund_transfer',
        'fund_id', p_transfer -> 'to_fund_id',$old$,
       $new$'account_role', CASE v_act WHEN 'loan' THEN 'due_to_other_funds'
          WHEN 'repayment' THEN 'due_from_other_funds' ELSE 'fund_transfer' END,
        'fund_id', p_transfer -> 'to_fund_id',$new$),
      ('private.native_entry_request_within(jsonb,integer)', 7,
       $old$'lines', 'other_order', 'same_terms']$old$,
       $new$'lines', 'other_order', 'same_terms', 'loan_id', 'due_on']$new$),
      ('private.native_entry_request_within(jsonb,integer)', 8,
       $old$    || CASE WHEN (p_entry ->> 'same_terms')$old$,
       $new$    || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
         'loan_id', (p_entry ->> 'loan_id')::UUID, 'due_on', (p_entry ->> 'due_on')::DATE))
    || CASE WHEN (p_entry ->> 'same_terms')$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 9,
       $old$     OR (p_origin <> 'fund_transfer' AND pg_catalog.jsonb_exists(p_request, 'same_terms'))$old$,
       $new$     OR ((p_origin <> 'fund_transfer' OR p_request ->> 'corrects_entry_id' IS NOT NULL)
         AND pg_catalog.jsonb_exists_any(p_request, ARRAY['loan_id', 'due_on']))
     OR (p_origin <> 'fund_transfer' AND pg_catalog.jsonb_exists(p_request, 'same_terms'))$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 10,
       $old$  entry.origin := p_origin;$old$,
       $new$  entry.origin := p_origin;
  entry.loan_id := (p_request ->> 'loan_id')::UUID;$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 11,
       $old$    SELECT e.id, e.origin, e.entry_date$old$,
       $new$    SELECT e.id, e.origin, e.entry_date, e.loan_id$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 12,
       $old$      INTO v_original.id, v_original.origin, v_original.entry_date$old$,
       $new$      INTO v_original.id, v_original.origin, v_original.entry_date, entry.loan_id$new$),
      ('private.native_entry_role_problem(text,text)', 13,
       $old$('bank', 'fund_transfer') THEN 'not_a_transfer_account'$old$,
       $new$(
               'bank', 'fund_transfer', 'due_from_other_funds', 'due_to_other_funds')
               THEN 'not_a_transfer_account' END
           WHEN p_origin = 'source_fact' THEN
             CASE WHEN p_account_role IN ('due_from_other_funds', 'due_to_other_funds') THEN 'fund_loan_account'$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 14,
       $old$  v_entry.content := private.native_entry_content$old$,
       $new$  IF p_origin = 'fund_transfer' AND v_entry.correction IS NULL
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

  v_entry.content := private.native_entry_content$new$),
      ('private.native_entry_content(private.accounting_entries,jsonb)', 15,
       $old$  SELECT pg_catalog.jsonb_build_object(
    'format', CASE$old$,
       $new$  SELECT (CASE WHEN (p_entry).loan_id IS NULL THEN '{}'::JSONB
    ELSE pg_catalog.jsonb_build_object('loan_id', (p_entry).loan_id) END
    || pg_catalog.jsonb_build_object(
    'format', CASE$new$),
      ('private.native_entry_content(private.accounting_entries,jsonb)', 16,
       $old$  )::TEXT;$old$,
       $new$  ))::TEXT;$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 17,
       $old$e.content_sha256, e.posted_at, e.posted_by$old$,
       $new$e.content_sha256, e.posted_at, e.posted_by, e.loan_id$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 18,
       $old$v_entry.content_sha256, v_entry.posted_at, v_entry.posted_by$old$,
       $new$v_entry.content_sha256, v_entry.posted_at, v_entry.posted_by, v_entry.loan_id$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 19,
       $old$ || private.native_entry_shown(v_entry,$old$,
       $new$ || CASE WHEN v_entry.loan_id IS NULL THEN '{}'::JSONB
       ELSE pg_catalog.jsonb_build_object('loan_id', v_entry.loan_id) END
    || private.native_entry_shown(v_entry,$new$),
      ('tenant_guard.post_fund_transfer(uuid,uuid,jsonb,text,uuid,uuid)', 20,
       $old$IF p_transfer -> 'same_terms' = 'true'::JSONB THEN$old$,
       $new$IF p_transfer -> 'same_terms' = 'true'::JSONB OR p_transfer ->> 'act' = 'loan' THEN$new$),
      ('private.native_entry_request_within(jsonb,integer)', 21,
       $old$      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE$old$,
       $new$      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE
      AND (p_entry ->> 'loan_id' ~ c_uuid) IS NOT FALSE
      AND (p_entry ->> 'due_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
           AND pg_catalog.pg_input_is_valid(p_entry ->> 'due_on', 'date')) IS NOT FALSE$new$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 22,
       $old$  SELECT e.id INTO v_held$old$,
       $new$  IF EXISTS (
    SELECT 1 FROM private.accounting_fund_loans AS a
     WHERE a.tenant_id = p_tenant_id AND a.command_id = p_command_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
  END IF;

  SELECT e.id INTO v_held$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 23,
       $old$  IF p_origin IN ('opening', 'source_fact') THEN
  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$old$,
       $new$  -- A move cannot disclose the balances or status of a Fund outside these books.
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
  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 24,
       $old$    IF NOT EXISTS (
      SELECT 1 FROM public.funds AS f$old$,
       $new$    IF p_origin <> 'fund_transfer' AND NOT EXISTS (
      SELECT 1 FROM public.funds AS f$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 26,
       $old$  v_compares BOOLEAN;$old$,
       $new$  v_compares BOOLEAN;
  v_policy TEXT;
  v_loan private.accounting_fund_loans;
  v_start DATE;
  v_open BIGINT;$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 27,
       $old$o.debit_amount AS amount$old$,
       $new$o.debit_amount AS amount, o.account_role AS outgoing$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 28,
       $old$i.account_role = 'fund_transfer'$old$,
       $new$i.account_role IN ('fund_transfer', 'due_from_other_funds', 'due_to_other_funds')$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 29,
       $old$o.account_role = 'fund_transfer'$old$,
       $new$o.account_role IN ('fund_transfer', 'due_from_other_funds', 'due_to_other_funds')$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 30,
       $old$  v_compares := private.native_transfer_compares($old$,
       $new$  IF v_moved.outgoing = 'due_from_other_funds' AND p_entry.correction IS NULL THEN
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

  v_compares := private.native_transfer_compares($new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 31,
       $old$  -- What is above zero for each need counts, so one that was overdrawn hides no other.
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

$old$,
       $new$  SELECT pg_catalog.min(d.cash - d.held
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

$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 32,
       $old$ || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object($old$,
       $new$ || CASE WHEN p_origin = 'fund_transfer' AND entry.correction IS NULL
         AND refusals = '[]'::JSONB AND lines #>> '{0,account_role}' = 'due_from_other_funds'
       THEN pg_catalog.jsonb_build_object(
         'restricted_amount', private.native_loan_restricted(entry, lines))
       ELSE '{}'::JSONB END
    || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object($new$),
      ('tenant_guard.preview_fund_transfer(uuid,uuid,jsonb)', 33,
       $old$  ) || private.native_entry_shown$old$,
       $new$  ) || CASE WHEN p_transfer ->> 'act' = 'loan' AND v_check.refusals = '[]'::JSONB THEN
    pg_catalog.jsonb_build_object(
      'restricted_amount', private.native_loan_restricted(v_check.entry, v_check.lines))
    ELSE '{}'::JSONB END
    || private.native_entry_shown$new$),
      ('private.native_transfer_entry_holds(private.accounting_entries)', 34,
       $old$    WHEN (p_entry).correction IS NOT NULL THEN$old$,
       $new$    WHEN (p_entry).loan_id IS NOT NULL THEN EXISTS (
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
    WHEN (p_entry).correction IS NOT NULL THEN$new$),
      ('private.native_transfer_entry_holds(private.accounting_entries)', 35,
       $old$AND o.origin <> 'fund_transfer')$old$,
       $new$AND (o.origin <> 'fund_transfer' OR o.loan_id IS NOT NULL))$new$),
      ('private.native_book_faults(uuid,uuid,bigint)', 36,
       $old$  SELECT p.period_start INTO v_month$old$,
       $new$  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fault', 'source_differs', 'entry_id', a.id) ORDER BY a.id), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_fund_loans AS a
   WHERE a.tenant_id = p_tenant_id AND a.legal_entity_id = p_legal_entity_id
     AND a.native_preparation = p_native_preparation AND private.native_fund_loan_holds(a) IS NOT TRUE;
  faults := faults || v_found;

  SELECT p.period_start INTO v_month$new$),
      ('private.native_book_guards()', 37,
       $old$    ('accounting_entries', 'foreign_key', 'accounting_entries_books_fk', NULL),$old$,
       $new$    ('accounting_entries', 'foreign_key', 'accounting_entries_loan_fk', NULL),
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
    ('accounting_entries', 'foreign_key', 'accounting_entries_books_fk', NULL),$new$),
      ('private.native_transfer_entry_holds(private.accounting_entries)', 38,
       $old$                 AND l.fund_id = o.fund_id) = 1$old$,
       $new$                 AND l.fund_id = o.fund_id) = 1
             AND pg_catalog.count(*) FILTER (
               WHERE l.account_role = 'bank' AND l.debit_amount = o.debit_amount
                 AND l.fund_id <> o.fund_id) = 1$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 39,
       $old$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'$old$,
       $new$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
             WHEN c.account_role IN ('due_from_other_funds', 'due_to_other_funds')
               AND (c.fund_kind <> 'missionary') IS NOT TRUE THEN 'fund_unknown'$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 40,
       $old$             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)$old$,
       $new$             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)
               OR (c.account_role = 'due_from_other_funds' AND c.balance < 0)
               OR (c.account_role = 'due_to_other_funds' AND c.balance > 0)$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 41,
       $old$    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'$old$,
       $new$    -- A Fund has to find all its borrowers and lenders among the other Funds.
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
    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'$new$)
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

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
