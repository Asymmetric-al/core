-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the readers is no longer
-- serving. The release before it does not call them.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.missionary_supporter_requests();
DROP FUNCTION public.missionary_supporter_recurring(uuid, uuid[], integer);
DROP FUNCTION tenant_guard.missionary_supporter_recurring(uuid, uuid[], integer);
DROP FUNCTION public.missionary_supporter_monthly(uuid[]);
DROP FUNCTION public.missionary_supporter_summary(timestamptz, date);
DROP FUNCTION public.missionary_supporter_gifts(uuid);
DROP FUNCTION public.missionary_supporter_recent_gifts();
DROP FUNCTION public.missionary_supporter_names(uuid[]);
DROP FUNCTION public.missionary_supporters(integer, integer);
DROP FUNCTION private.worker_named_givers(uuid, uuid, uuid[]);

NOTIFY pgrst, 'reload schema';

COMMIT;
