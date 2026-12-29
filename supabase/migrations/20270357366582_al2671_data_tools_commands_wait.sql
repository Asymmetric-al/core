-- EXPAND-EXCEPTION: Release 13 has none of these Phase 30 wrappers. WP13 keeps its grants. issue=AL-2671
-- The new import commands wait for their permissions. O102 restores each
-- grant with its Phase 12 check. No command body or table changes.
--
-- Recovery. A second run leaves the same grants in place. This read-only
-- check is true once the transaction has committed:
-- Check begins
-- SELECT NOT pg_catalog.has_function_privilege(
--   'authenticated', 'public.list_import_legal_holds(uuid)', 'EXECUTE'
-- ) AS committed;
-- Check ends
-- Follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
BEGIN;
SET LOCAL lock_timeout = '5s';

REVOKE EXECUTE ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.finish_data_import_plan(uuid, uuid, uuid, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.list_import_legal_holds(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.list_imports_source_namespaces(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.open_data_import_plan(uuid, uuid, uuid, integer, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.place_import_legal_hold(uuid, uuid, text, uuid, text, date) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_data_import(uuid, uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_data_import_outcomes(uuid, uuid, text, integer, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_data_import_plan(uuid, uuid, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_data_import_problems(uuid, uuid, integer, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_imports_source_namespace(uuid, uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.read_imports_switches(uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean, uuid) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.register_imports_source_namespace(uuid, text, text, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.release_import_legal_hold(uuid, uuid, uuid, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.request_data_import_plan(uuid, uuid, uuid, integer) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb) FROM authenticated;
REVOKE EXECUTE ON FUNCTION public.start_data_import(uuid, uuid, text) FROM authenticated;

COMMIT;
