-- Rollback of 20270320020000_al3564_staff_documents.sql (AL-3564).
-- Run it before rollback_20270320010000, after the application that calls the
-- commands is rolled back. It refuses while any staff document or file of the
-- kind exists: keep the forward migration and repair forward, because dropping
-- the row would hide a file that is still stored. Audit rows stay.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.staff_documents, private.stored_files
  IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.staff_documents)
     OR EXISTS (SELECT 1 FROM private.stored_files WHERE kind = 'staff_document') THEN
    RAISE EXCEPTION 'Staff documents exist. Keep the store and repair forward.'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.start_staff_document(TEXT, TEXT, BIGINT);
DROP FUNCTION public.pending_staff_document(UUID);
DROP FUNCTION public.add_staff_document(UUID, TEXT);
DROP FUNCTION public.list_staff_documents();
DROP FUNCTION public.open_staff_document(UUID);
DROP FUNCTION public.remove_staff_document(UUID);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_staff_document(UUID, TEXT, TEXT, BIGINT);
DROP FUNCTION tenant_guard.pending_staff_document(UUID, UUID);
DROP FUNCTION tenant_guard.add_staff_document(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.list_staff_documents(UUID);
DROP FUNCTION tenant_guard.open_staff_document(UUID, UUID);
DROP FUNCTION tenant_guard.remove_staff_document(UUID, UUID);
RESET ROLE;

DROP TABLE private.staff_documents;
DELETE FROM private.file_kinds WHERE kind = 'staff_document';

NOTIFY pgrst, 'reload schema';
COMMIT;
