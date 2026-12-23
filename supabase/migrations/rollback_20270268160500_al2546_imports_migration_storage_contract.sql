-- Rollback of 20270268160500_al2546_imports_migration_storage_contract.sql.
-- It refuses while the deletion log holds a row. A later table that uses the
-- retention class or the state guard makes the drops fail, and nothing changes.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_deletion_log IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_deletion_log) THEN
    RAISE EXCEPTION 'The deletion log holds rows. Keep the table and repair forward.';
  END IF;
END;
$empty$;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type = 'imports_migration_deletion_log';
DROP TABLE public.imports_migration_deletion_log;
DROP FUNCTION private.imports_migration_forward_only();
DROP TYPE public.imports_migration_retention_class;

NOTIFY pgrst, 'reload schema';
COMMIT;
