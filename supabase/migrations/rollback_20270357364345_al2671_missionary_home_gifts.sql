-- Down for the migration of the same name, without rollback_.
-- Run it after the application release that calls the readers is no longer
-- serving. The release before it does not call the functions. It stops, and
-- changes nothing, while public.missionary_giving_summary stands, which reads
-- one of them: roll that one's migration back first.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $guard$
BEGIN
  IF to_regprocedure('public.missionary_giving_summary(timestamptz, date)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the migration of public.missionary_giving_summary first: it reads private.worker_posted_gifts.'
      USING ERRCODE = '2BP01';
  END IF;
END
$guard$;

DROP FUNCTION public.missionary_named_partners(uuid[]);
DROP FUNCTION public.missionary_recent_gifts();
DROP FUNCTION private.worker_posted_gifts(uuid, uuid, date, integer);

NOTIFY pgrst, 'reload schema';

COMMIT;
