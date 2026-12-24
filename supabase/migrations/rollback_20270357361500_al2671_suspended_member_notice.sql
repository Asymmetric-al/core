-- Rollback of 20270357361500_al2671_suspended_member_notice.sql: drops
-- public.current_user_in_suspended_organization(text). Mission Control and the
-- missionary workspace then show their general text on Core's own address, as
-- they do for any failed read, so the app needs no change first.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.current_user_in_suspended_organization(text);

NOTIFY pgrst, 'reload schema';

COMMIT;
