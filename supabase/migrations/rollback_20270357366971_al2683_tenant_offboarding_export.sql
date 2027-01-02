-- Down for 20270357366971_al2683_tenant_offboarding_export.sql (AL-2683). It stops while an
-- export is on record: the table is the record of who may fetch a closed organization's data.
-- The empty private bucket tenant-exports stays: Storage deletes a bucket through its API
-- only, and the forward migration accepts it.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.tenant_offboarding_exports IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tenant_offboarding_exports) THEN
    RAISE EXCEPTION 'An organization was exported. Keep this migration and fix forward.'
      USING ERRCODE = '55000';
  END IF;
END $$;

DROP FUNCTION public.read_offboarding_export_for_download(uuid);
DROP FUNCTION public.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb);
DROP FUNCTION public.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text);
DROP FUNCTION public.tenant_offboarding_entries(uuid, integer);
DROP FUNCTION public.claim_tenant_offboarding_step(uuid);
DROP FUNCTION public.list_tenant_offboarding_exports(uuid);
DROP FUNCTION public.resume_tenant_offboarding_export(uuid, text);
DROP FUNCTION public.start_tenant_offboarding_export(uuid, uuid, text, text);
DROP FUNCTION platform.save_tenant_offboarding_archive(uuid, uuid, jsonb, jsonb);
DROP FUNCTION platform.finish_tenant_offboarding_step(uuid, uuid, text, bigint, jsonb, jsonb, text);
DROP FUNCTION platform.tenant_offboarding_entries(uuid, integer);
DROP FUNCTION platform.claim_tenant_offboarding_step(uuid);
DROP FUNCTION platform.tenant_offboarding_exports(uuid);
DROP FUNCTION platform.resume_tenant_offboarding_export(uuid, text);
DROP FUNCTION platform.start_tenant_offboarding_export(uuid, uuid, text, text);
DROP FUNCTION private.password_proof_is_recent();
DROP FUNCTION private.offboarding_manifest(public.tenant_offboarding_exports);
DROP FUNCTION private.hold_offboarding_export(uuid, uuid);
DROP FUNCTION private.offboarding_reason(text);
DROP FUNCTION private.record_offboarding_event(public.tenant_offboarding_exports, uuid, text, jsonb);
DROP FUNCTION private.offboarding_export_json(public.tenant_offboarding_exports);
DROP FUNCTION private.plan_offboarding_steps(public.tenant_offboarding_exports);
DROP FUNCTION private.offboarding_files_page(uuid, jsonb);
DROP FUNCTION private.offboarding_refused_file(text, text, text);
DROP FUNCTION private.offboarding_key_refusal(uuid, text, text);
DROP FUNCTION private.offboarding_folders(uuid);
DROP FUNCTION private.offboarding_rows_page(text, uuid, jsonb);
DROP FUNCTION private.offboarding_key_columns(oid);
DROP FUNCTION private.offboarding_omitted_columns(text);
DROP FUNCTION private.offboarding_sources();
DROP FUNCTION private.offboarding_row_filter(text);
DROP FUNCTION private.offboarding_care_tasks(uuid);
DROP FUNCTION private.offboarding_excluded_dispatches(uuid);
DROP FUNCTION private.offboarding_ordinary_mail(uuid);
DROP FUNCTION private.offboarding_ordinary_pictures(uuid);
DROP FUNCTION private.offboarding_cms_scope(oid, text, integer);
DROP TABLE private.tenant_offboarding_export_steps;
DROP TABLE public.tenant_offboarding_exports;
DROP FUNCTION private.offboarding_progress_fits(jsonb, bigint, bigint);
DROP FUNCTION private.offboarding_digest_state_fits(jsonb, bigint);
DROP FUNCTION private.offboarding_archive_parts_fit(uuid, uuid, jsonb, bigint);
DROP FUNCTION private.offboarding_archive_part_key(uuid, uuid, bigint);

COMMIT;

NOTIFY pgrst, 'reload schema';
