-- Rollback of 20270357364750_al3339_eve_model_policy_versions.sql: drops the read of
-- Eve model-policy versions older than the catalog. It writes no row.
--
-- Roll the application back first. While a release that calls
-- public.read_eve_model_policy_versions still runs, its "Show older versions"
-- fails; the catalog and every action on a listed version keep working.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.read_eve_model_policy_versions(UUID, INTEGER, INTEGER);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_eve_model_policy_versions(UUID, INTEGER, INTEGER);
RESET ROLE;

DROP FUNCTION private.eve_model_policy_versions(INTEGER, INTEGER);

NOTIFY pgrst, 'reload schema';

COMMIT;
