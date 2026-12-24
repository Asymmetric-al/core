-- Rollback of 20270357354000_al2437_private_file_store.sql (AL-2437).
-- Run it after the rollback of every kind of file, with the file cleanup job
-- stopped. It refuses while a kind, a file or
-- a removal exists, because its rows are the only record of the stored bytes.
-- The openings recorded in public.audit_logs stay.
-- service_role does not get UPDATE, DELETE and TRUNCATE on that table back: the
-- older release does not use them, and the recorded openings stay protected.
-- The empty private bucket private-files stays: Storage deletes a bucket
-- through its API only, and the forward migration accepts it.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.file_kinds, private.stored_files, private.file_holds,
  private.file_removals
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.file_kinds)
     OR EXISTS (SELECT 1 FROM private.stored_files)
     OR EXISTS (SELECT 1 FROM private.file_removals) THEN
    RAISE EXCEPTION 'Private files exist. Keep the store and repair forward.'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.due_file_cleanup(INTEGER);
DROP FUNCTION public.record_checked_file(UUID, TEXT, BIGINT, TEXT, TEXT);
DROP FUNCTION public.discard_file(UUID, TEXT);
DROP FUNCTION public.claim_file_removal(UUID);
DROP FUNCTION public.finish_file_removal(UUID, INTEGER, TEXT);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.record_checked_file(UUID, UUID, TEXT, BIGINT, TEXT, TEXT);
DROP FUNCTION tenant_guard.discard_file(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.claim_file_removal(UUID, UUID);
DROP FUNCTION tenant_guard.finish_file_removal(UUID, UUID, INTEGER, TEXT);
RESET ROLE;

DROP FUNCTION tenant_guard.start_file(tenant_guard.command_context, TEXT, TEXT, TEXT, BIGINT);
DROP FUNCTION tenant_guard.pending_file(tenant_guard.command_context, TEXT, UUID);
DROP FUNCTION tenant_guard.keep_file(tenant_guard.command_context, TEXT, UUID);
DROP FUNCTION tenant_guard.open_file(tenant_guard.command_context, TEXT, UUID, TEXT);
DROP FUNCTION tenant_guard.record_file_opening(tenant_guard.command_context, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION tenant_guard.hold_file(tenant_guard.command_context, TEXT, UUID, TEXT);
DROP FUNCTION tenant_guard.release_file_hold(tenant_guard.command_context, TEXT, UUID, TEXT);
DROP FUNCTION tenant_guard.require_file_right(tenant_guard.command_context, TEXT, TEXT);
DROP FUNCTION tenant_guard.file_right(tenant_guard.command_context, TEXT, TEXT);
DROP FUNCTION private.stored_object_generation(UUID, UUID);

DROP VIEW tenant_guard.file_cleanup_anchors;
DROP TABLE private.file_holds;
DROP TABLE private.stored_files;
DROP TABLE private.file_removals;
DROP TABLE private.file_kinds;
DROP FUNCTION private.stored_file_is_written_once();
DROP FUNCTION private.queue_stored_file_removal();
DROP FUNCTION private.stored_file_is_kept();
DROP FUNCTION private.file_hold_is_released_once();

NOTIFY pgrst, 'reload schema';
COMMIT;
