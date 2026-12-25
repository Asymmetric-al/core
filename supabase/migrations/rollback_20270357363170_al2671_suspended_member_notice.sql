-- Rollback of 20270357363170_al2671_suspended_member_notice.sql: drops
-- public.current_user_in_suspended_organization(text) and
-- public.current_user_never_staff(). Mission Control and the missionary
-- workspace then show their general text on Core's own address, and every page
-- is wiped when the sign-in service ended its session. The app does both for
-- any failed read, so it needs no change first.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.current_user_in_suspended_organization(text);

DROP FUNCTION public.current_user_never_staff();

NOTIFY pgrst, 'reload schema';

COMMIT;
