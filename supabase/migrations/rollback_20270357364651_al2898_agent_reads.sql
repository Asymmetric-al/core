-- Rollback of 20270357364651_al2898_agent_reads.sql. Operator use only; the migration runner never
-- applies it. Run it before the rollback of 20270357364650, and only when no server that calls
-- these functions is live. It removes the counts of the present minute and when each agent was
-- last used. The audit log keeps its rows. Dropping the table takes ACCESS EXCLUSIVE on
-- public.tenants and authz.service_accounts: readers wait too, until it commits. If it stops at
-- lock_timeout it has changed nothing: run it again.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.agent_read_accounting_report_gaps(BYTEA, TEXT, DATE);
DROP FUNCTION public.agent_read_accounting_report(BYTEA, TEXT, DATE, DATE);
DROP FUNCTION public.take_agent_request(BYTEA, TEXT);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.agent_read_accounting_report_gaps(UUID, BYTEA, TEXT, DATE);
DROP FUNCTION tenant_guard.agent_read_accounting_report(UUID, BYTEA, TEXT, DATE, DATE);
DROP FUNCTION tenant_guard.take_agent_request(UUID, BYTEA, TEXT);
RESET ROLE;
DROP TABLE private.agent_request_counts;

NOTIFY pgrst, 'reload schema';

COMMIT;
