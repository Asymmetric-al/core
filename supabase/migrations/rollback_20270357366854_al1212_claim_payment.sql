-- Rollback of 20270357366854_al1212_claim_payment.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls its five commands is rolled
-- back. It refuses once somebody prepared a package, and for a role that row
-- security would keep from seeing it.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)')), FALSE)
     OR pg_catalog.to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL
     OR pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857, 20270357366856 and 20270357366855 first.';
  END IF;
END;
$order$;

SET LOCAL row_security = off;

LOCK TABLE private.reimbursement_packages IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.reimbursement_packages) THEN
    RAISE EXCEPTION 'The reimbursement packages hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
SET LOCAL row_security = on;

DROP FUNCTION public.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID);
DROP FUNCTION public.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID);
DROP FUNCTION public.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID);
DROP FUNCTION public.read_reimbursement_packages(UUID, UUID, UUID);
DROP FUNCTION public.read_reimbursements(UUID, TEXT, UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_reimbursement_payment(UUID, TEXT, UUID, JSONB, BIGINT, DATE, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.release_reimbursement_package(UUID, UUID, TEXT, TEXT, DATE, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.prepare_reimbursement_package(UUID, UUID, UUID[], UUID, UUID);
DROP FUNCTION tenant_guard.read_reimbursement_packages(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.read_reimbursements(UUID, TEXT, UUID, UUID);
RESET ROLE;

DO $patch$
DECLARE
  v_added CONSTANT TEXT := $added$      ('staff_finance', 'expenses.reimburse'),
$added$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_added, ''))
     <> pg_catalog.length(v_added) THEN
    RAISE EXCEPTION 'Unexpected text of authz.assignment_capabilities';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_added, '');
END;
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  v_added CONSTANT TEXT := $added$    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
$added$;
  v_definition TEXT;
BEGIN
  v_definition := pg_catalog.pg_get_functiondef('tenant_guard.record_export_audit(uuid,uuid,uuid,text,text,text,jsonb,text,text)'::REGPROCEDURE);

  IF pg_catalog.length(v_definition)
       - pg_catalog.length(pg_catalog.replace(v_definition, v_added, ''))
     <> pg_catalog.length(v_added) THEN
    RAISE EXCEPTION 'Unexpected text of tenant_guard.record_export_audit';
  END IF;

  EXECUTE pg_catalog.replace(v_definition, v_added, '');
END;
$patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.expense_decision(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'disposition', d.disposition,
           'note', d.note,
           'decided_at', d.recorded_at,
           'owed_minor', o.amount_minor
         )
    FROM private.expense_decisions AS d
    LEFT JOIN private.approved_expense_snapshots AS s
      ON s.tenant_id = d.tenant_id
     AND s.claim_id = d.claim_id
     AND s.version = d.version
    LEFT JOIN private.reimbursement_obligations AS o
      ON o.tenant_id = s.tenant_id
     AND o.approved_snapshot_id = s.id
   WHERE d.tenant_id = p_tenant_id
     AND d.claim_id = p_claim_id
     AND d.version = p_version
     AND d.item = 1;
$$;
COMMENT ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) IS
  'What was decided about one sent version of an expense, why, and what is owed for it, or null while nobody decided (AL-1192).';

COMMENT ON FUNCTION private.expense_program_can_start(UUID, UUID) IS
  'Whether a Legal Entity may turn its Expense Program on. No in production and without an environment marker, because nobody can record yet that an amount owed was paid (AL-1184, AL-1192).';

DROP FUNCTION private.reimbursement_standing(UUID);
DROP TABLE private.reimbursement_payment_coverage;
DROP TABLE private.external_payment_occurrences;
DROP TABLE private.reimbursement_handoff_coverage;
DROP TABLE private.reimbursement_execution_claims;
DROP TABLE private.reimbursement_package_items;
DROP TABLE private.reimbursement_packages;
DROP FUNCTION private.check_reimbursement_payment();
DROP FUNCTION private.check_reimbursement_handoff();
DROP FUNCTION private.check_reimbursement_package();
DROP FUNCTION private.reimbursement_package_content(UUID, UUID, TEXT, UUID[]);

DROP INDEX private.reimbursement_obligations_newest_idx;
ALTER TABLE private.reimbursement_obligations
  DROP CONSTRAINT reimbursement_obligations_scope_key;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
