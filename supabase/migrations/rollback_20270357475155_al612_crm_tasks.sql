-- Keep all task and attention rows intact; remove only the CRM task queue reader functions.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.crm_task_rows(uuid, text);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.crm_task_assignments(uuid);
RESET ROLE;

NOTIFY pgrst, 'reload schema';
COMMIT;
