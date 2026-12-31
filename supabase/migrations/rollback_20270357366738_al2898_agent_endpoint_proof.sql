-- Rollback of 20270357366738_al2898_agent_endpoint_proof.sql. Operator use only; the migration runner
-- never applies it. Run it only when no server that serves the endpoint for agents is live. It
-- removes no data. If it stops at lock_timeout it has changed nothing: run it again.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.agent_can_view_accounting(BYTEA, TEXT);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.agent_can_view_accounting(UUID, BYTEA, TEXT);
RESET ROLE;

NOTIFY pgrst, 'reload schema';

COMMIT;
