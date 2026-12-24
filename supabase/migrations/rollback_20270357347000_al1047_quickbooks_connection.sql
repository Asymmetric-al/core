-- Rollback of 20270357347000_al1047_quickbooks_connection.sql. Operator use
-- only; the migration runner never applies it. Run it only while that migration
-- is the newest applied and after the application that calls these functions is
-- rolled back. It refuses while any attempt, grant or connection exists.
--
-- Run it in a quiet period. Dropping the foreign keys of these tables takes
-- ACCESS EXCLUSIVE on public.tenants, public.accounting_roots and
-- private.accounting_destinations until this commits. While it waits for those
-- locks (5 seconds at most) and while it holds them, every read of
-- public.tenants waits behind it, giving included.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_connection_attempts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_provider_grants IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_grant_credentials IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_destination_connections IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_connection_attempts)
     OR EXISTS (SELECT 1 FROM private.accounting_provider_grants)
     OR EXISTS (SELECT 1 FROM private.accounting_grant_credentials)
     OR EXISTS (SELECT 1 FROM private.accounting_destination_connections) THEN
    RAISE EXCEPTION 'accounting connections hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.reject_accounting_connection(UUID, UUID, TEXT, UUID);
DROP FUNCTION public.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION public.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID);
DROP FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID);
DROP FUNCTION public.read_accounting_connection(UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.reject_accounting_connection(UUID, UUID, TEXT, UUID);
DROP FUNCTION tenant_guard.stage_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TIMESTAMPTZ, UUID);
DROP FUNCTION tenant_guard.consume_accounting_connection(UUID, TEXT, TEXT, TEXT, UUID);
DROP FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID);
DROP FUNCTION tenant_guard.read_accounting_connection(UUID, UUID);
RESET ROLE;
DROP FUNCTION private.accounting_attempt_problem(private.accounting_connection_attempts, UUID, UUID, TEXT);
DROP FUNCTION private.outside_books_refusal(UUID, UUID);
DROP FUNCTION private.outside_books_can_connect(UUID, UUID);
DROP TABLE private.accounting_destination_connections;
DROP TABLE private.accounting_grant_credentials;
DROP TABLE private.accounting_provider_grants;
DROP TABLE private.accounting_connection_attempts;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
