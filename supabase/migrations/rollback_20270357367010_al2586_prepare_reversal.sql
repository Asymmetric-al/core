-- AL-2586. Only before the first attempt is prepared. Restore the earlier application and workers before
-- this step, because they ask for attempts.
-- Recovery. Roll back this transaction on a lock timeout. After an attempt is stored, repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_import_effects,
           public.imports_migration_import_reversals, public.imports_migration_reversal_items,
           public.imports_migration_reversal_outcomes, public.imports_migration_reversal_steps,
           public.imports_migration_job_turns IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_import_reversals)
     OR EXISTS (SELECT FROM public.imports_migration_job_turns) THEN
    RAISE EXCEPTION 'imports: an Import reversal is stored' USING ERRCODE = '55000';
  END IF;
END;
$check$;

DROP FUNCTION public.prepare_import_reversal(uuid, uuid, uuid, uuid, integer);
DROP FUNCTION public.read_import_reversals(uuid, uuid, uuid[]);
DROP FUNCTION public.read_reversal_items(uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer);
DROP FUNCTION public.read_reversal_job(uuid, uuid);
DROP FUNCTION public.read_reversal_page(uuid, uuid, bigint);
DROP FUNCTION public.record_reversal_page(uuid, uuid, bigint, jsonb);
DROP FUNCTION public.interrupt_reversal(uuid, uuid, bigint, text);
DROP FUNCTION public.give_up_reversal(uuid, uuid, bigint);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.prepare_import_reversal(uuid, uuid, uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.read_import_reversals(uuid, uuid, uuid, uuid[]);
DROP FUNCTION tenant_guard.read_reversal_items(uuid, uuid, uuid, uuid, uuid, bigint, text, text, text, uuid, integer);
DROP FUNCTION tenant_guard.read_reversal_job(uuid, uuid);
DROP FUNCTION tenant_guard.read_reversal_page(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.record_reversal_page(uuid, uuid, bigint, jsonb);
DROP FUNCTION tenant_guard.interrupt_reversal(uuid, uuid, bigint, text);
DROP FUNCTION tenant_guard.give_up_reversal(uuid, uuid, bigint);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.reversal_time(timestamptz);
DROP FUNCTION tenant_guard.reversal_reader(uuid, uuid, uuid, text[]);
DROP FUNCTION tenant_guard.end_reversal_chunk(public.imports_migration_import_reversals, uuid, bigint, text);
DROP FUNCTION tenant_guard.reversal_job(public.imports_migration_import_reversals, public.imports_migration_imports, integer, text);
DROP FUNCTION tenant_guard.hold_reversal(uuid, uuid, bigint, boolean, boolean);
DROP FUNCTION tenant_guard.seal_reversal(public.imports_migration_import_reversals, text);
DROP FUNCTION tenant_guard.store_reversal_step(public.imports_migration_import_reversals, text, text, uuid, text, uuid, integer);
DROP FUNCTION tenant_guard.reversal_page(public.imports_migration_import_reversals, integer);
DROP FUNCTION tenant_guard.reversal_units(public.imports_migration_import_reversals, uuid[], text[]);
DROP FUNCTION tenant_guard.reversal_keys(public.imports_migration_import_reversals, integer);
DROP FUNCTION tenant_guard.reversal_decision(text, text);
DROP FUNCTION tenant_guard.reversal_closed(public.imports_migration_import_reversals, public.imports_migration_imports, timestamptz);
DROP FUNCTION tenant_guard.reversal_evidence_fits(public.imports_migration_imports);
DROP FUNCTION tenant_guard.import_still_writes(public.imports_migration_imports);
DROP FUNCTION tenant_guard.hold_reversal_switches(uuid);
DROP FUNCTION tenant_guard.reversal_is_on(uuid);

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL AND record_type IN (
   'imports_migration_import_reversals', 'imports_migration_reversal_items', 'imports_migration_reversal_outcomes',
   'imports_migration_reversal_steps', 'imports_migration_job_turns');

DROP TABLE public.imports_migration_job_turns;
DROP TABLE public.imports_migration_reversal_steps;
DROP TABLE public.imports_migration_reversal_outcomes;
DROP TABLE public.imports_migration_reversal_items;
DROP TABLE public.imports_migration_import_reversals;
DROP FUNCTION private.guard_import_reversal();
DROP FUNCTION private.guard_reversal_outcome();
DROP FUNCTION private.guard_job_turn();
DROP FUNCTION private.analyze_import_effects_once();

DROP INDEX public.imports_migration_import_effects_household_idx;
DROP INDEX public.imports_migration_import_effects_members_idx;
DROP INDEX public.imports_migration_import_effects_order_idx;
DROP INDEX public.imports_migration_import_effects_person_idx;
DROP INDEX public.imports_migration_import_effects_target_idx;
DROP FUNCTION tenant_guard.reversal_target(text, text, uuid, uuid);

NOTIFY pgrst, 'reload schema';

COMMIT;
