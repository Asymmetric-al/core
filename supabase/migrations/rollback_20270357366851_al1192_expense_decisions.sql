-- Rollback of 20270357366851_al1192_expense_decisions.sql. Operator use only;
-- the migration runner never applies it. Run it only while that migration is
-- the newest applied and after the application that calls decide_expense_claim
-- is rolled back. It refuses once somebody decided about an expense, and for a
-- role that row security would keep from seeing it.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'previous_submission') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.read_own_expenses(uuid,uuid,boolean)')), FALSE)
     OR pg_catalog.to_regprocedure('private.own_expense_is_readable(uuid,uuid,uuid,bigint)') IS NOT NULL
     OR pg_catalog.to_regclass('private.reimbursement_packages') IS NOT NULL
     OR COALESCE((SELECT pg_catalog.strpos(p.prosrc, 'private.field_command_reused(') > 0
                     FROM pg_catalog.pg_proc AS p
                    WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.decide_expense_claim(uuid,uuid,text,text,uuid,uuid)')), FALSE)
     OR pg_catalog.to_regprocedure('authz.caller_support_assignment_ids()') IS NOT NULL
     OR pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857, 20270357366856, 20270357366855, 20270357366854, 20270357366853 and 20270357366852 first.';
  END IF;
END;
$order$;

SET LOCAL row_security = off;

LOCK TABLE private.expense_decisions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.expense_decisions) THEN
    RAISE EXCEPTION 'The expense decisions hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
SET LOCAL row_security = on;

DROP FUNCTION public.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.decide_expense_claim(UUID, UUID, TEXT, TEXT, UUID, UUID);
RESET ROLE;
DROP FUNCTION private.expense_claimant_can_answer(UUID, UUID, BIGINT);

CREATE OR REPLACE FUNCTION private.expense_claim_end(p_tenant_id UUID, p_claim_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN EXISTS (
             SELECT 1
               FROM private.expense_draft_closures AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.claim_id = p_claim_id
           ) THEN 'put_away'
         END;
$$;
COMMENT ON FUNCTION private.expense_claim_end(UUID, UUID) IS
  'Why an expense can no longer be changed or sent, or null. The slice that decides about expenses adds its own reason (AL-1184).';

CREATE OR REPLACE FUNCTION private.expense_decision(p_tenant_id UUID, p_claim_id UUID, p_version BIGINT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::JSONB;
$$;
COMMENT ON FUNCTION private.expense_decision(UUID, UUID, BIGINT) IS
  'What was decided about one sent version of an expense, or null. Nobody can decide yet: the slice that adds the decision replaces this function (AL-1184).';

COMMENT ON FUNCTION private.expense_program_can_start(UUID, UUID) IS
  'Whether a Legal Entity may turn its Expense Program on. No in production and without an environment marker, because nobody can decide about a claim yet. The slice that delivers the decision (#1192) replaces this function (AL-1184).';

DROP TABLE private.reimbursement_obligations;
DROP TABLE private.approved_expense_snapshots;
DROP TABLE private.expense_decisions;
DROP FUNCTION private.check_approved_expense_snapshot();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
