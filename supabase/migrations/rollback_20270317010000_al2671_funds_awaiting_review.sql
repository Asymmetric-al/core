-- Rollback of 20270317010000_al2671_funds_awaiting_review.sql: drops the staff
-- reader it added. No row, grant or other function changes. Revert the admin
-- app first: its organization funds summary would answer without the
-- awaiting-review figures.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.staff_organization_funds_awaiting_review();

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');

COMMIT;
