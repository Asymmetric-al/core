-- Down of 20270357366100_al2671_missionary_giving_summary.sql. Run it as the
-- migrating postgres role, after the release that calls the reader is no longer
-- serving. It removes one function and touches no row.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

DROP FUNCTION public.missionary_giving_summary(timestamptz, date);

NOTIFY pgrst, 'reload schema';

COMMIT;
