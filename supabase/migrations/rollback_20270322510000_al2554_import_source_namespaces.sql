-- Rollback of 20270322510000_al2554_import_source_namespaces.sql.
-- It refuses while a namespace is recorded: a source ID saved under one would
-- no longer say which source it came from.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_source_namespaces IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_source_namespaces) THEN
    RAISE EXCEPTION 'Source namespaces are recorded. Keep the table and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.register_imports_source_namespace(uuid, text, text, text);
DROP FUNCTION public.read_imports_source_namespace(uuid, uuid);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.register_imports_source_namespace(uuid, text, text, text);
DROP FUNCTION tenant_guard.read_imports_source_namespace(uuid, uuid);
RESET ROLE;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type = 'imports_migration_source_namespaces';

DROP TABLE public.imports_migration_source_namespaces;

NOTIFY pgrst, 'reload schema';
COMMIT;
