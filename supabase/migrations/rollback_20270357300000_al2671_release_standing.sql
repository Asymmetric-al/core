-- Drops the two functions 20270357300000 added. The admin release that calls
-- them must be rolled back first; while it runs without them, Web Studio says
-- it couldn't check.

BEGIN;

SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.web_studio_release_standing(uuid, uuid[]);
DROP FUNCTION public.web_studio_organization_giving_open(uuid);

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
