-- Rollback of 20270312060000_al696_fund_code.sql (AL-696).
-- The command, the reader and their helpers are dropped, so no code can change.
-- The column, its checks, the trigger that gives a new fund its code, the
-- tenant_guard column grants and the field_policies rows stay, so no code is
-- lost, every new fund can still be saved, and
-- docs/security/field-policies/manifest.json still describes the database.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.set_organization_fund_code(UUID, UUID, TEXT);
DROP FUNCTION public.organization_fund_fixed_codes(UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.set_organization_fund_code(UUID, UUID, TEXT);
DROP FUNCTION tenant_guard.organization_fund_fixed_codes(UUID);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.fund_code_names_worker(UUID, TEXT);
DROP FUNCTION private.fund_code_is_fixed(UUID, UUID);

NOTIFY pgrst, 'reload schema';
COMMIT;
