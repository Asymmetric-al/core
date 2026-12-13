-- Rollback for 20270163010000_wp8_staff_posted_contribution_rows.sql.
-- Roll back the application first so no reader calls
-- public.staff_posted_contribution_rows(uuid, uuid[]), then run this file as
-- the migrating postgres role.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.staff_posted_contribution_rows(uuid, uuid[]);
NOTIFY pgrst, 'reload schema';
COMMIT;
