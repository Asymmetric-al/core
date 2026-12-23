-- Rollback of 20270313050000_al2552_import_switches.sql.
-- It refuses while a switch, an unlock, an off or evidence is recorded: dropping
-- the tables would lose the trail and turn import reversal back on.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE
  public.imports_migration_switch_changes,
  public.imports_migration_gate_evidence,
  public.imports_migration_global_reversal_changes,
  public.imports_migration_global_gate_evidence
  IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_switch_changes)
     OR EXISTS (SELECT FROM public.imports_migration_gate_evidence)
     OR EXISTS (SELECT FROM public.imports_migration_global_reversal_changes)
     OR EXISTS (SELECT FROM public.imports_migration_global_gate_evidence) THEN
    RAISE EXCEPTION 'Switches or gate evidence are recorded. Keep the tables and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean);
DROP FUNCTION public.record_imports_gate_evidence(uuid, text, text, text);
DROP FUNCTION public.imports_switches(uuid);
DROP FUNCTION public.set_import_reversal_everywhere(boolean, integer);
DROP FUNCTION public.record_global_imports_gate_evidence(text, text, text);
DROP FUNCTION public.read_imports_switches(uuid);
DROP FUNCTION public.read_job_imports_switches(uuid);
DROP FUNCTION public.halt_imports_kind(uuid, text, text, integer);
DROP FUNCTION platform.change_imports_switch(uuid, text, boolean, integer, jsonb, boolean);
DROP FUNCTION platform.record_imports_gate_evidence(uuid, text, text, text);
DROP FUNCTION platform.imports_switches(uuid);
DROP FUNCTION platform.set_import_reversal_everywhere(boolean, integer);
DROP FUNCTION platform.record_global_imports_gate_evidence(text, text, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.halt_imports_kind(uuid, uuid, text, text, integer);
DROP FUNCTION tenant_guard.read_job_imports_switches(uuid, uuid);
DROP FUNCTION tenant_guard.read_imports_switches(uuid);
RESET ROLE;
DROP FUNCTION tenant_guard.write_imports_gate_evidence(uuid, uuid, text, text, text);
DROP FUNCTION tenant_guard.write_imports_switch(uuid, uuid, text, text, boolean, integer, jsonb, boolean);
DROP FUNCTION tenant_guard.imports_switch_states(uuid);
DROP FUNCTION private.imports_global_evidence_recorded(text, text);
DROP FUNCTION private.imports_reversal_everywhere();
DROP FUNCTION private.imports_environment();

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN (
     'imports_migration_switch_changes',
     'imports_migration_gate_evidence',
     'imports_migration_global_reversal_changes',
     'imports_migration_global_gate_evidence'
   );

DROP TABLE public.imports_migration_switch_changes;
DROP TABLE public.imports_migration_gate_evidence;
DROP TABLE public.imports_migration_global_reversal_changes;
DROP TABLE public.imports_migration_global_gate_evidence;

NOTIFY pgrst, 'reload schema';
COMMIT;
