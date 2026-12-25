-- Rollback of 20270357364600_al695_source_readiness.sql: Giving stops telling
-- accounting that its posted gifts are ready.
--
-- Rows already in private.accounting_source_readiness_changes stay, because
-- nothing removes a row of that trail. An entity that is ready stays so until
-- its evidence ends, at most 35 days after the last check, and then shows
-- 'evidence_stale'.
--
-- Roll the application back first. Its schedule calls the two public
-- functions and fails without them.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.posted_gifts_contract_due(INTEGER);
DROP FUNCTION public.check_posted_gifts_contract(UUID);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.check_posted_gifts_contract(UUID, UUID);
RESET ROLE;

REVOKE EXECUTE ON FUNCTION private.record_accounting_source_readiness(
  UUID, UUID, TEXT, BIGINT, BOOLEAN, TEXT, INTEGER, BOOLEAN, TEXT[], TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT
) FROM tenant_guard;
REVOKE INSERT ON private.accounting_source_readiness_changes FROM tenant_guard;
DROP POLICY tenant_guard_giving_declares ON private.accounting_source_readiness_changes;

COMMIT;
