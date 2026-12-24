-- Rollback for 20270357321000_al2671_staff_crm_person_record.sql
-- Roll back the Mission Control application first: its person record calls the
-- function. The function writes nothing, so no data is lost.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.staff_crm_person_record(uuid, integer);

NOTIFY pgrst, 'reload schema';
COMMIT;
