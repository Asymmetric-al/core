-- Rollback of 20270357365565_al2562_imports_list.sql.
-- It removes a read only: no import is changed or lost. Roll the application back
-- first, because the Imports list calls this function.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_data_imports(uuid, boolean, text, text, uuid, date, date, integer, integer);
RESET ROLE;

NOTIFY pgrst, 'reload schema';
COMMIT;
