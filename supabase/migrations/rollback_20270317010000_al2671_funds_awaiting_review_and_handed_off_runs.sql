-- Rollback of 20270317010000_al2671_funds_awaiting_review_and_handed_off_runs.sql:
-- drops the two staff readers it added. No row, grant or other function
-- changes; public.admin_workflow_run_summaries() was never touched. Revert
-- the admin app first: its organization funds summary would answer without
-- the awaiting-review figures, and its Workflow runs page would fail.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.staff_workflow_run_summaries();
DROP FUNCTION public.staff_organization_funds_awaiting_review();

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');

COMMIT;
