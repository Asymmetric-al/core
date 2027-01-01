-- Rollback of 20270357366879_al2687_care_readers.sql. The applications that call the two readers
-- must be gone first. The lines they wrote stay in private.sensitive_read_audit.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.read_member_care_overview(BOOLEAN);
DROP FUNCTION public.read_member_care_profile(UUID, TEXT, TIMESTAMPTZ, UUID);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_member_care_overview(UUID, BOOLEAN);
DROP FUNCTION tenant_guard.read_member_care_profile(UUID, UUID, TEXT, TIMESTAMPTZ, UUID);
RESET ROLE;

REVOKE EXECUTE ON FUNCTION public.member_care_directory_rows(UUID, UUID, INTEGER) FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
