-- Rollback of 20270357180000_al1055_designation_mapping.sql. Operator use only;
-- the migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls these functions is rolled
-- back. It refuses while any mapping version exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_mapping_versions IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_mapping_assignments IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_mapping_versions)
     OR EXISTS (SELECT 1 FROM private.accounting_mapping_assignments) THEN
    RAISE EXCEPTION 'accounting mapping versions exist; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.activate_accounting_fund_mapping(UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID);
DROP FUNCTION public.read_accounting_fund_mapping(UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.activate_accounting_fund_mapping(UUID, UUID, BIGINT, JSONB, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_fund_mapping(UUID, UUID);
RESET ROLE;
DROP FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[]);
DROP FUNCTION private.accounting_mapping_coverage(UUID, UUID, TEXT, TEXT, BIGINT, UUID[]);
DROP FUNCTION private.accounting_mapping_resolution(UUID, UUID, TEXT, TEXT, BIGINT, UUID[]);
DROP FUNCTION private.accounting_mapping_in_force(UUID, UUID, TEXT, TEXT);
DROP FUNCTION private.accounting_mapping_books(UUID, UUID);
DROP FUNCTION private.accounting_mapping_content(TEXT, TEXT, INTEGER, BIGINT, TEXT, JSONB);
DROP TABLE private.accounting_mapping_assignments;
DROP TABLE private.accounting_mapping_versions;
DROP FUNCTION private.accounting_mapping_complete();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
