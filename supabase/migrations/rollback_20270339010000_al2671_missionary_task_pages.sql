-- Down for 20270339010000_al2671_missionary_task_pages.sql. Deploy the earlier
-- release first: the later one calls these functions. No row is touched.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

DROP FUNCTION public.missionary_task_sort_key(text, uuid, uuid, uuid);
DROP FUNCTION public.missionary_task_counts(timestamptz, timestamptz, uuid);
DROP FUNCTION public.missionary_task_page(text, timestamptz, timestamptz, text, text, text, uuid, text, jsonb, integer);
DROP FUNCTION private.task_in_view(text, text, timestamptz, timestamptz, timestamptz);
DROP FUNCTION private.task_priority_of(text);
DROP FUNCTION private.task_type_of(text);
DROP FUNCTION private.task_status_of(text);

NOTIFY pgrst, 'reload schema';
COMMIT;
