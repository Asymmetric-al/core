-- Rollback of 20270357366921_al1217_field_records.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and after
-- the application that calls its six commands is rolled back. It refuses once there is a
-- reviewed schedule or a hold, and without a schedule there is no choice and no result. It
-- refuses too for a role that row security would keep from seeing them.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

LOCK TABLE private.field_records_schedules, private.field_records_holds IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_records_schedules)
     OR EXISTS (SELECT 1 FROM private.field_records_holds) THEN
    RAISE EXCEPTION 'The Field Accounts records have a schedule or a hold; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;
SET LOCAL row_security = on;

DROP FUNCTION public.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION public.place_field_records_hold(UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID);
DROP FUNCTION public.save_field_records_period(UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID);
DROP FUNCTION public.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION public.read_field_records(UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_field_record_results(UUID, UUID, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.release_field_records_hold(UUID, UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.place_field_records_hold(UUID, UUID, TEXT, UUID, TEXT, TEXT, DATE, UUID, UUID);
DROP FUNCTION tenant_guard.save_field_records_period(UUID, UUID, TEXT, BIGINT, BIGINT, INTEGER, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_field_record_list(UUID, UUID, TEXT, TEXT, TEXT);
DROP FUNCTION tenant_guard.read_field_records(UUID);
RESET ROLE;
DROP FUNCTION tenant_guard.lock_field_records(tenant_guard.command_context, UUID);

DO $capability$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
  v_finance CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.manage_records''),\n';
  v_admin CONSTANT TEXT := E'      (''tenant_administration'', ''field_accounts.manage_records''),\n';
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_text, v_finance)) <> 2
     OR pg_catalog.cardinality(pg_catalog.string_to_array(v_text, v_admin)) <> 2 THEN
    RAISE EXCEPTION 'unexpected_assignment_capabilities' USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(pg_catalog.replace(v_text, v_finance, ''), v_admin, '');
END;
$capability$;

DROP FUNCTION private.staff_field_record_list(UUID, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION private.staff_field_records_kind(UUID, UUID, TEXT, TIMESTAMPTZ);
DROP FUNCTION private.staff_field_records(UUID, UUID[], TEXT[], TIMESTAMPTZ);
DROP FUNCTION private.field_records_staff_name(UUID, UUID);
DROP FUNCTION private.field_account_records_faults(UUID, UUID, TEXT[], TEXT);
DROP FUNCTION private.field_account_records_rules(UUID, UUID, TEXT[]);
DROP FUNCTION private.field_records_in_force(UUID, UUID, TIMESTAMPTZ);
DROP FUNCTION private.field_records_review(UUID, UUID, TEXT, TIMESTAMPTZ, BOOLEAN, BOOLEAN);
DROP FUNCTION private.field_record_answers(UUID, UUID, TEXT, TIMESTAMPTZ);
DROP FUNCTION private.field_records_choice(UUID, UUID, TEXT, TEXT, INTEGER[], TIMESTAMPTZ);
DROP FUNCTION private.field_records_withheld(TEXT, TEXT);
DROP FUNCTION private.field_records_period_end(TIMESTAMPTZ, TEXT, INTEGER);
DROP FUNCTION private.field_records(UUID, UUID, TEXT);
DROP FUNCTION private.field_records_of_gift_retry(UUID, UUID);
DROP FUNCTION private.field_records_of_records_hold(UUID, UUID);
DROP FUNCTION private.field_records_of_records_decision(UUID, UUID);
DROP FUNCTION private.field_records_of_support_publication(UUID, UUID);
DROP FUNCTION private.field_records_of_support_access(UUID, UUID);
DROP FUNCTION private.field_records_of_reimbursement_package(UUID, UUID);
DROP FUNCTION private.field_records_of_reimbursement_payment(UUID, UUID);
DROP FUNCTION private.field_records_obligation_subjects(UUID);
DROP FUNCTION private.field_records_of_expense_claim(UUID, UUID);
DROP FUNCTION private.field_records_of_expense_program(UUID, UUID);
DROP FUNCTION private.field_records_of_support_cycle(UUID, UUID);
DROP FUNCTION private.field_records_of_support_cadence(UUID, UUID);
DROP FUNCTION private.field_records_of_support_rule(UUID, UUID);
DROP FUNCTION private.field_records_of_support_source(UUID, UUID);
DROP FUNCTION private.field_records_of_support_participant(UUID, UUID);
DROP FUNCTION private.field_records_of_support_assignment(UUID, UUID);
DROP TYPE private.field_record;

DROP TABLE private.field_records_hold_releases;
DROP TABLE private.field_records_holds;
DROP TABLE private.field_records_results;
DROP TABLE private.field_records_choices;
DROP TABLE private.field_records_impacts;
DROP TABLE private.field_records_schedules;
DROP TABLE private.field_records_purposes;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
