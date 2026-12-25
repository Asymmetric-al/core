-- Rollback of 20270357380000_al2555_retention_sweep.sql.
-- It refuses while a setting, a run or a finding is recorded: dropping the tables would lose the trail,
-- and a pause would be forgotten. Stop the dispatch recovery scan of the application first; without
-- these functions it only reports that the sweep could not be requested.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE
  public.imports_migration_sweep_settings,
  public.imports_migration_sweep_class_reports,
  public.imports_migration_sweep_runs,
  public.imports_migration_sweep_findings
  IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_sweep_settings)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_class_reports)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_runs)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_findings) THEN
    RAISE EXCEPTION 'Sweep settings or runs are recorded. Keep the tables and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.change_imports_sweep(text, text, text, integer);
DROP FUNCTION public.imports_sweep_settings();
DROP FUNCTION public.request_import_sweeps(integer);
DROP FUNCTION public.report_import_sweep_page(uuid, bigint);
DROP FUNCTION public.delete_import_sweep_artifact(uuid, bigint, text, uuid, integer);
DROP FUNCTION public.finish_import_sweep(uuid, bigint);
DROP FUNCTION platform.change_imports_sweep(text, text, text, integer);
DROP FUNCTION platform.imports_sweep_settings();
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.finish_import_sweep(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer);
DROP FUNCTION tenant_guard.report_import_sweep_page(uuid, uuid, bigint);
RESET ROLE;
DROP FUNCTION tenant_guard.hold_import_sweep(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.count_undeleted_artifacts(uuid, uuid[]);
DROP FUNCTION tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid);
DROP FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer);
DROP FUNCTION tenant_guard.sweep_artifact_size(uuid, text, uuid);
DROP FUNCTION tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid);
DROP FUNCTION tenant_guard.sweep_sources();
DROP FUNCTION public.import_sweep_cadences();
DROP FUNCTION private.record_imports_class_reports(public.imports_migration_retention_class[]);
DROP FUNCTION private.imports_sweep_state();
DROP FUNCTION private.imports_sweep_modes();
DROP FUNCTION private.imports_deletion_date(public.imports_migration_retention_class, jsonb);
DROP FUNCTION private.imports_tenant_closed_at(uuid);
DROP FUNCTION private.imports_deletion_rule_version();

REVOKE DELETE ON TABLE
  public.imports_migration_held_rows,
  public.imports_migration_plan_decisions,
  public.imports_migration_staged_rows,
  public.imports_migration_plan_revisions,
  public.imports_migration_mapping_versions,
  public.imports_migration_imports
  FROM tenant_guard;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN (
     'imports_migration_sweep_settings',
     'imports_migration_sweep_class_reports',
     'imports_migration_sweep_runs',
     'imports_migration_sweep_findings'
   );

DROP TABLE public.imports_migration_sweep_findings;
DROP TABLE public.imports_migration_sweep_runs;
DROP TABLE public.imports_migration_sweep_class_reports;
DROP TABLE public.imports_migration_sweep_settings;

NOTIFY pgrst, 'reload schema';
COMMIT;
