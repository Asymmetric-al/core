-- Operator-only inverse for AL-1220, before a review or schedule exists.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;
LOCK TABLE private.field_account_readiness_manifests IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_readiness_manifests) THEN
    RAISE EXCEPTION 'field_account_readiness_in_use' USING ERRCODE = '2BP01';
  END IF;
END;
$$;
DELETE FROM private.field_records_purposes WHERE purpose = 'readiness_review';
SET LOCAL row_security = on;
DROP FUNCTION public.prepare_field_account_readiness(UUID, UUID, TEXT, UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION public.read_field_account_readiness(UUID, UUID, TEXT);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.prepare_field_account_readiness(UUID, UUID, TEXT, UUID, UUID, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.read_field_account_readiness(UUID, UUID, TEXT);
RESET ROLE;
DROP FUNCTION private.field_account_rehearsal_faults(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);
DROP FUNCTION private.field_account_readiness_faults(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);
DROP FUNCTION private.field_account_review_objections(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, BOOLEAN);
DROP FUNCTION private.field_account_readiness_review(UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION private.field_account_readiness_inputs(UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION private.field_account_release_generation();
DROP FUNCTION private.field_records_of_readiness_review(UUID, UUID);
DROP TABLE private.field_account_readiness_manifests;
COMMIT;
