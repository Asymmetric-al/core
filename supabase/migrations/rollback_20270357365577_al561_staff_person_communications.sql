-- Rollback for 20270357365577_al561_staff_person_communications.sql
-- Roll back the Mission Control application first: its person record calls the
-- reader. The reader writes nothing, so no message is lost.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION IF EXISTS public.staff_person_communications(uuid, integer);
DROP FUNCTION IF EXISTS private.staff_communication_outcome(text, text, text, jsonb);

DELETE FROM public.field_policies
 WHERE record_type = 'communication_timeline_staff'
   AND tenant_id IS NULL;

NOTIFY pgrst, 'reload schema';
COMMIT;
