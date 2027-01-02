-- Takes 20270357366975_al2594_correct_people.sql back. The functions hold nothing, and nothing calls them
-- before an Import reversal can run.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION tenant_guard.correct_reversal_page(public.imports_migration_import_reversals, integer, uuid, bigint);
DROP FUNCTION tenant_guard.correct_reversal_item(public.imports_migration_import_reversals, bigint, text, boolean, jsonb);
DROP FUNCTION tenant_guard.waiting_households(public.imports_migration_import_reversals, public.imports_migration_reversal_items[]);
DROP FUNCTION tenant_guard.household_is_emptied(public.imports_migration_import_reversals, uuid, bigint[]);
DROP FUNCTION tenant_guard.reversal_changes(public.imports_migration_import_reversals, public.imports_migration_reversal_items[], uuid, bigint);
DROP FUNCTION tenant_guard.earlier_value(public.imports_migration_import_reversals, jsonb);
DROP FUNCTION tenant_guard.correct_people_record(uuid, jsonb);
DROP FUNCTION tenant_guard.lock_people_corrections(uuid, jsonb);

COMMIT;
