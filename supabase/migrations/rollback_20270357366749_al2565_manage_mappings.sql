-- AL-2565. Restore the read-only header registry before the first management action.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_remembered_activity IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_remembered_activity) THEN
    RAISE EXCEPTION 'imports: a mapping has already changed' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.read_remembered_mappings(uuid, integer, integer, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_remembered_mappings(uuid, integer, integer, text);
RESET ROLE;

DROP FUNCTION public.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.change_remembered_mapping(uuid, uuid, uuid, integer, integer, text, text);
RESET ROLE;

REVOKE UPDATE (mapping_name, deleted_at) ON TABLE public.imports_migration_remembered_mappings FROM tenant_guard;
COMMENT ON TABLE public.imports_migration_remembered_mappings IS
  'Confirmed source choices (AL-2565). tenant_guard grants: SELECT, INSERT on public.imports_migration_remembered_mappings';
CREATE OR REPLACE TRIGGER imports_migration_remembered_mappings_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_remembered_mappings
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_remembered_mappings ENABLE ALWAYS TRIGGER imports_migration_remembered_mappings_no_mutate;
DROP FUNCTION private.guard_remembered_mapping();
DELETE FROM public.field_policies WHERE record_type = 'imports_migration_remembered_activity';
DROP TABLE public.imports_migration_remembered_activity;

COMMIT;
