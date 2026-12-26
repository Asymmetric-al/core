-- Rollback of 20270357365576_al620_create_imported_person.sql. It drops two functions and no data.
-- The code that calls the entry goes first.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]);
RESET ROLE;

NOTIFY pgrst, 'reload schema';

COMMIT;
