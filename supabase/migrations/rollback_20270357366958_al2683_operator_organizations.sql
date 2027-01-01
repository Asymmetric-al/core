-- Down for 20270357366958 (AL-2683, FR-84). Roll back the build that lists organizations in the operator area first.
-- No row was written.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.operator_organizations(text, integer);
DROP FUNCTION platform.operator_organizations(text, integer);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
