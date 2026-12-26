-- Takes 20270357404001_al2569_import_questions.sql back. It drops six functions and no data. The code
-- that calls them goes first.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.file_crm_duplicates(uuid, uuid, uuid, jsonb);
DROP FUNCTION public.check_crm_people(uuid, uuid, jsonb);
DROP FUNCTION public.find_crm_people(uuid, uuid, jsonb);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.file_crm_duplicates(uuid, uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.check_crm_people(uuid, uuid, jsonb);
DROP FUNCTION tenant_guard.find_crm_people(uuid, uuid, jsonb);
RESET ROLE;

NOTIFY pgrst, 'reload schema';

COMMIT;
