-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the readers is no longer
-- serving. The release before it does not call the functions.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.missionary_named_partners(uuid[]);
DROP FUNCTION public.missionary_recent_gifts();
DROP FUNCTION private.worker_posted_gifts(uuid, uuid, date, integer);

NOTIFY pgrst, 'reload schema';

COMMIT;
