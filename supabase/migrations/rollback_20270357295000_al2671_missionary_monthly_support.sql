-- Down for 20270357295000_al2671_missionary_monthly_support.sql. Deploy the
-- earlier release first: the later one calls the reader. No row is touched.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

DROP FUNCTION public.missionary_monthly_support(uuid[]);
DROP FUNCTION private.worker_monthly_lines(uuid, uuid);
DROP INDEX public.recurring_lines_worker_groups;

NOTIFY pgrst, 'reload schema';
COMMIT;
