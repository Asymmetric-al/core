-- Rollback of 20270357366856_al1141_people_receipts_in_the_command_log.sql. Operator use only;
-- the migration runner never applies it. Run it only while that migration is the newest applied.
-- All signed-in staff of an organization read the receipts of its support assignments again. No
-- row changes.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF pg_catalog.to_regclass('private.expense_card_findings') IS NOT NULL THEN
    RAISE EXCEPTION 'later_expense_migrations_applied'
      USING ERRCODE = '55000', HINT = 'Undo 20270357366857 first.';
  END IF;
END;
$order$;

DROP POLICY "support assignment receipts by legal entity" ON public.crm_command_logs;
DROP FUNCTION authz.caller_support_assignment_ids();

COMMIT;
