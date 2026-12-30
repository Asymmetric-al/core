-- Restore the Phase 30 wrapper grants from before AL-2671.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT EXECUTE ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_data_import_plan(uuid, uuid, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_import_legal_holds(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_imports_source_namespaces(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.open_data_import_plan(uuid, uuid, uuid, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.place_import_legal_hold(uuid, uuid, text, uuid, text, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_data_import(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_data_import_outcomes(uuid, uuid, text, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_data_import_plan(uuid, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_data_import_problems(uuid, uuid, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_imports_source_namespace(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_imports_switches(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint) TO authenticated;
GRANT EXECUTE ON FUNCTION public.register_imports_source_namespace(uuid, text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_import_legal_hold(uuid, uuid, uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.request_data_import_plan(uuid, uuid, uuid, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_data_import(uuid, uuid, text) TO authenticated;

COMMIT;
