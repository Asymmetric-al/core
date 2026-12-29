-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the reader is no longer
-- serving. The release before it does not call it.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.signed_in_giver_starts_unnamed(uuid, uuid, uuid);

NOTIFY pgrst, 'reload schema';

COMMIT;
