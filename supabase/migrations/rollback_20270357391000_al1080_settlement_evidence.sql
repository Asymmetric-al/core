-- Rollback of 20270357391000_al1080_settlement_evidence.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that calls these functions is rolled back. It
-- refuses while any payout or balance movement is kept. The checkpoints alone are not
-- evidence and go with the tables.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.settlement_accounts, private.processor_payouts, private.settlement_components
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.processor_payouts)
     OR EXISTS (SELECT 1 FROM private.settlement_components) THEN
    RAISE EXCEPTION 'settlement evidence is kept; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.settlement_due_work(INTEGER);
DROP FUNCTION public.start_settlement_read(UUID);
DROP FUNCTION public.record_settlement_page(UUID, UUID, JSONB);
DROP FUNCTION public.record_settlement_failure(UUID, UUID, TEXT, TEXT);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_settlement_read(UUID, UUID);
DROP FUNCTION tenant_guard.record_settlement_page(UUID, UUID, UUID, JSONB);
DROP FUNCTION tenant_guard.record_settlement_failure(UUID, UUID, UUID, TEXT, TEXT);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.keep_settlement_components(UUID, UUID, JSONB, TEXT);
DROP FUNCTION private.keep_processor_payouts(UUID, UUID, JSONB, TEXT);
DROP FUNCTION private.settlement_component_ok(JSONB);
DROP FUNCTION private.settlement_payout_ok(JSONB);
DROP FUNCTION private.settlement_unread_payout_ok(JSONB, BOOLEAN);
DROP FUNCTION private.settlement_next_read(UUID);
DROP FUNCTION private.settlement_unread_payouts(UUID, JSONB, JSONB, JSONB, TIMESTAMPTZ);
DROP FUNCTION private.settlement_payouts_to_read(UUID, TEXT, JSONB);
DROP FUNCTION private.settlement_read_refusal(UUID, TEXT, BOOLEAN);
DROP FUNCTION private.settlement_organization_active(UUID);
DROP FUNCTION private.settlement_component_class(TEXT, TEXT);
DROP FUNCTION private.settlement_catalog_version();
DROP TABLE private.settlement_components;
DROP TABLE private.processor_payouts;
DROP TABLE private.settlement_accounts;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
