-- AL-1410. Revert the Web Studio consumer first. No website records change.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION IF EXISTS public.web_studio_active_sites(uuid);
COMMIT;
