-- Rollback of 20270357366980_al2558_import_files.sql.
-- It refuses once an upload is recorded: the row is the only place that says which file of
-- custody belongs to an import, and under which import profile it was accepted. Roll the
-- application back first. It replaces nothing, because the migration replaced nothing.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_uploads IN ACCESS EXCLUSIVE MODE;
DO $unused$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_uploads) THEN
    RAISE EXCEPTION 'An upload is recorded. Keep its record and repair forward.';
  END IF;
END;
$unused$;

DROP FUNCTION public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text);
DROP FUNCTION public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint);
DROP FUNCTION public.finish_data_import_upload(uuid, uuid, uuid, text, text);
DROP FUNCTION public.cancel_data_import_upload(uuid, uuid, uuid);
DROP FUNCTION public.read_data_import_file(uuid, uuid);
DROP FUNCTION public.read_data_import_header(uuid, uuid, uuid, integer, integer);
DROP FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text);
DROP FUNCTION public.confirm_data_import_file_encoding(uuid, uuid, uuid);
DROP FUNCTION public.read_import_file_job(uuid);
DROP FUNCTION public.record_import_file_verdict(uuid, text);
DROP FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb);
DROP FUNCTION public.stop_import_file_read(uuid, text);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text);
DROP FUNCTION tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint);
DROP FUNCTION tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text);
DROP FUNCTION tenant_guard.cancel_data_import_upload(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.read_data_import_file(uuid, uuid);
DROP FUNCTION tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer);
DROP FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, text);
DROP FUNCTION tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.read_import_file_job(uuid, uuid);
DROP FUNCTION tenant_guard.record_import_file_verdict(uuid, uuid, text);
DROP FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb);
DROP FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text);
RESET ROLE;
DROP FUNCTION tenant_guard.hold_import_file(uuid, uuid, bigint, boolean);
DROP FUNCTION tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid);
DROP FUNCTION tenant_guard.describe_import_upload(uuid, uuid);
DROP TRIGGER imports_migration_imports_forget_file_content ON public.imports_migration_imports;
DROP FUNCTION private.forget_imports_migration_file_content();
DROP TABLE public.imports_migration_uploads;
DROP FUNCTION private.guard_imports_migration_upload();

DELETE FROM public.field_policies WHERE record_type = 'imports_migration_uploads';

NOTIFY pgrst, 'reload schema';

COMMIT;
