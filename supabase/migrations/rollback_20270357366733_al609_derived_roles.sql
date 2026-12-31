-- AL-609. Retire the reader without changing the underlying facts.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
DROP FUNCTION public.crm_derived_roles(uuid,uuid);
COMMIT;
