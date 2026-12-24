-- Rollback of 20270357410000_al2557_import_records.sql.
-- It refuses while an import or one of its steps is recorded: who confirmed what,
-- and what happened to each row, would be lost.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_import_steps
  IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_imports)
     OR EXISTS (SELECT FROM public.imports_migration_import_steps) THEN
    RAISE EXCEPTION 'Imports are recorded. Keep the tables and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.start_data_import(uuid, uuid, text);
DROP FUNCTION public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint);
DROP FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean);
DROP FUNCTION public.open_data_import_plan(uuid, uuid, uuid, integer, text);
DROP FUNCTION public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb);
DROP FUNCTION public.finish_data_import_plan(uuid, uuid, uuid, integer);
DROP FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer);
DROP FUNCTION public.read_data_import(uuid, uuid);
DROP FUNCTION public.read_data_import_plan(uuid, uuid, integer);
DROP FUNCTION public.read_data_import_problems(uuid, uuid, integer, integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_data_import(uuid, uuid, text);
DROP FUNCTION tenant_guard.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint);
DROP FUNCTION tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean);
DROP FUNCTION tenant_guard.open_data_import_plan(uuid, uuid, uuid, integer, text);
DROP FUNCTION tenant_guard.stage_data_import_rows(uuid, uuid, integer, integer, jsonb);
DROP FUNCTION tenant_guard.finish_data_import_plan(uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.read_data_import(uuid, uuid);
DROP FUNCTION tenant_guard.read_data_import_plan(uuid, uuid, integer);
DROP FUNCTION tenant_guard.read_data_import_problems(uuid, uuid, integer, integer);
RESET ROLE;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN (
     'imports_migration_imports',
     'imports_migration_import_steps',
     'imports_migration_mapping_versions',
     'imports_migration_plan_revisions',
     'imports_migration_staged_rows',
     'imports_migration_row_outcomes'
   );

DROP TRIGGER import_batches_start_inserted ON private.import_batches;
DROP TRIGGER import_batches_start_updated ON private.import_batches;
DROP FUNCTION private.guard_first_importer_start();
DROP TABLE public.imports_migration_row_outcomes;
DROP TABLE public.imports_migration_staged_rows;
DROP TABLE public.imports_migration_plan_revisions;
DROP TABLE public.imports_migration_mapping_versions;
DROP TABLE public.imports_migration_import_steps;
DROP TABLE public.imports_migration_imports;
DROP FUNCTION private.guard_imports_migration_import();
DROP FUNCTION private.imports_ministry_time_zone(uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
