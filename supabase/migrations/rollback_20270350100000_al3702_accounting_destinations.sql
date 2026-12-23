-- Rollback of 20270350100000_al3702_accounting_destinations.sql. Operator use
-- only; the migration runner never applies it. Run it only while that migration
-- is the newest applied and after the application that calls these functions is
-- rolled back. It refuses while any destination, preparation or decision exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_native_preparations IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_native_decisions IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.accounting_destinations IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_native_preparations)
     OR EXISTS (SELECT 1 FROM private.accounting_native_decisions)
     OR EXISTS (SELECT 1 FROM private.accounting_destinations) THEN
    RAISE EXCEPTION 'accounting destinations hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID);
DROP FUNCTION public.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID);
DROP FUNCTION public.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID);
DROP FUNCTION public.read_accounting_books(UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.abandon_native_books(UUID, UUID, BIGINT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_books(UUID, UUID);
RESET ROLE;
DROP FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID);
DROP FUNCTION private.native_books_refusal(UUID, UUID);
DROP FUNCTION private.native_books_opening(UUID, JSONB);
DROP FUNCTION private.native_books_attestation();
DROP FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE);
DROP FUNCTION private.native_books_can_start(UUID, UUID);
DROP FUNCTION private.accounting_books_state(UUID, UUID);
DROP TABLE private.accounting_destinations;
DROP TABLE private.accounting_native_decisions;
DROP TABLE private.accounting_native_preparations;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
