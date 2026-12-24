-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the reader is no longer
-- serving. The release before it does not call the function.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.missionary_partners_with_gifts(uuid[]);

COMMIT;
