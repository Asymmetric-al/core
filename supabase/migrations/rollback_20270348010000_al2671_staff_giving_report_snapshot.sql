-- Rollback for 20270348010000_al2671_staff_giving_report_snapshot.sql
-- Roll back the application first: its Reports screen, CSV and organization
-- fund gifts call the function. Neither function writes anything, and the five
-- policy rows name a column no older release asks for, so no data is lost.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.staff_giving_report_snapshot(text, date, date, jsonb, integer);
DROP FUNCTION IF EXISTS private.staff_report_legacy_lines(uuid, uuid[]);

DELETE FROM public.field_policies
 WHERE record_type = 'crm_report_groups'
   AND field_key = 'currency'
   AND tenant_id IS NULL;

NOTIFY pgrst, 'reload schema';
COMMIT;
