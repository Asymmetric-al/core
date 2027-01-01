-- Rollback of 20270357366803_al3702_bank_reconciliation.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that shows reconciliations is rolled back. It refuses
-- while a bank account is linked to an account of the books, and so while any
-- reconciliation exists. That migration replaced two functions of the chart of accounts,
-- private.accounting_account_is_used and tenant_guard.read_accounting_chart. Both get
-- their earlier text back here.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.bank_ledger_links, private.bank_reconciliations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.database_identity()') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366840 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.bank_ledger_links)
     OR EXISTS (SELECT 1 FROM private.bank_reconciliations) THEN
    RAISE EXCEPTION 'a bank account is linked to the books; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_bank_reconciliations(UUID, UUID);
DROP FUNCTION public.read_bank_reconciliation(UUID, UUID, UUID);
DROP FUNCTION public.read_bank_reconciliation_list(UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER);
DROP FUNCTION public.read_finished_bank_reconciliation(UUID, UUID, UUID, INTEGER, INTEGER, INTEGER);
DROP FUNCTION public.link_bank_ledger(UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID);
DROP FUNCTION public.save_bank_reconciliation(UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID);
DROP FUNCTION public.change_bank_matches(UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID);
DROP FUNCTION public.settle_bank_reconciliation(UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_chart(
  p_tenant_id UUID,
  p_legal_entity_id UUID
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
  v_asked BOOLEAN;
  v_today DATE;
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
  v_asked := private.native_policy_asked(v_ctx.tenant_id, v_entity);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'today', v_today,
    'roles', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_role', r.account_role,
                 'class', r.account_class,
                 'normal_side', r.normal_side,
                 'donor_restrictions', r.donor_restrictions,
                 'several', r.several,
                 'starter_number', r.starter_number,
                 'starter_name', r.starter_name
               ) ORDER BY r.place)
        FROM private.accounting_account_roles() AS r
    ),
    'accounts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_id', a.account_id,
                 'account_role', a.account_role,
                 'number', a.number,
                 'name', a.name,
                 'revision', a.revision,
                 'retired_at', a.retired_at,
                 'role_is_fixed', a.retired_at IS NOT NULL
                   OR private.accounting_account_is_used(a.tenant_id, a.account_id)
               ) ORDER BY a.number COLLATE "C"), '[]'::JSONB)
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_entity
         AND a.native_preparation = v_books.native_preparation
    ),
    'designations', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'designation_id', d.designation_id,
                 'revision', d.revision,
                 'name', d.name,
                 'amount_cents', d.amount_cents,
                 'decided_by', d.decided_by,
                 'decided_on', d.decided_on,
                 'reason', d.reason,
                 'recorded_at', d.recorded_at,
                 'recorded_by_name', NULLIF(
                   private.profile_display_name(d.recorded_by), d.recorded_by::TEXT)
               ) ORDER BY d.designation_id, d.revision DESC), '[]'::JSONB)
        FROM private.accounting_board_designations AS d
       WHERE d.tenant_id = v_ctx.tenant_id
         AND d.legal_entity_id = v_entity
         AND d.native_preparation = v_books.native_preparation
    ),
    'designated_cents', (
      SELECT COALESCE(pg_catalog.sum(d.amount_cents), 0)::TEXT
        FROM private.accounting_designations_on(
          v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today) AS d
    ),
    'funds', CASE WHEN v_asked THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', f.id,
                 'name', f.name,
                 'restriction_class', f.restriction_class,
                 'is_active', COALESCE(f.is_active, FALSE)
               ) ORDER BY f.name, f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.fund_kind NOT IN ('missionary', 'system')
    ) ELSE '[]'::JSONB END,
    'policy', CASE WHEN v_asked THEN (
      SELECT pg_catalog.jsonb_build_object(
               'confirmed', COALESCE(
                 pg_catalog.jsonb_exists(p.content::JSONB -> 'choices', 'native_books'), FALSE),
               'not_decided', private.native_policy_undecided(p.content::JSONB))
        FROM (SELECT 1) AS asked
        LEFT JOIN private.accounting_policy_in_force(
          v_ctx.tenant_id, v_entity, 'posted_contributions') AS p ON TRUE
    ) END
  );
END;
$$;
DROP FUNCTION tenant_guard.read_bank_reconciliations(UUID, UUID);
DROP FUNCTION tenant_guard.read_bank_reconciliation(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.read_bank_reconciliation_list(UUID, UUID, UUID, TEXT, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER);
DROP FUNCTION tenant_guard.read_finished_bank_reconciliation(UUID, UUID, UUID, INTEGER, INTEGER, INTEGER);
DROP FUNCTION tenant_guard.link_bank_ledger(UUID, UUID, UUID, UUID, TEXT, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.save_bank_reconciliation(UUID, UUID, UUID, UUID, JSONB, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.change_bank_matches(UUID, UUID, UUID, JSONB, UUID[], BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.settle_bank_reconciliation(UUID, UUID, UUID, TEXT, TEXT, BIGINT, UUID, UUID);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_account_is_used(p_tenant_id UUID, p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.account_id = p_account_id
  );
$$;

COMMENT ON FUNCTION private.accounting_account_is_used(UUID, UUID) IS
  'Whether an account has a posted line. The role of a used account never changes (AL-3702).';

DROP TRIGGER accounting_entry_lines_reconciled ON private.accounting_entry_lines;
DROP TABLE private.bank_reconciliation_events;
DROP TABLE private.bank_reconciliation_members;
DROP TABLE private.bank_reconciliation_open_items;
DROP TABLE private.bank_reconciliations;
DROP TABLE private.bank_ledger_links;
DROP FUNCTION private.guard_bank_ledger_link();
DROP FUNCTION private.bank_account_of_ledger(UUID, UUID);
DROP FUNCTION private.guard_bank_reconciliation();
DROP FUNCTION private.guard_bank_reconciliation_work();
DROP FUNCTION private.reconciled_balance_problem(UUID, DATE, JSONB);
DROP FUNCTION private.keep_reconciled_balance();
DROP FUNCTION private.bank_reconciliation_scope(UUID, UUID);
DROP FUNCTION private.bank_reconciliation_start(UUID, UUID);
DROP FUNCTION private.bank_reconciliation_rows(UUID, UUID);
DROP FUNCTION private.bank_reconciliation_rows_page(
  UUID, UUID, BOOLEAN, BIGINT, DATE, DATE, INTEGER, INTEGER
);
DROP FUNCTION private.bank_reconciliation_lines(UUID, UUID);
DROP FUNCTION private.bank_reconciliation_figures(UUID, UUID);
DROP FUNCTION private.bank_reconciliation_proposals(UUID, UUID);
DROP FUNCTION private.changed_bank_reconciliations(UUID, UUID);
DROP FUNCTION private.bank_evidence_changes(UUID, UUID);
DROP FUNCTION private.account_reconciled_through_month(UUID, UUID, UUID, DATE);
DROP FUNCTION private.undo_misfit_bank_matches(UUID, UUID);
DROP FUNCTION private.bank_reconciliation_content(UUID, UUID);
DROP FUNCTION private.bank_fund_shares(UUID, UUID, JSONB);

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
