-- Rollback of 20270313010000_al696_fund_code.sql (AL-696).
-- The command, the reader and their helpers are dropped, so no code can change.
-- The column, its checks and the trigger that gives a new fund its code stay,
-- so no code is lost and every new fund can still be saved. The field_policies
-- rows stay because the column stays: they still say who may see it, also when
-- a reverted docs/security/field-policies/manifest.json no longer lists it.
-- tenant_guard loses UPDATE of the code, which only the dropped command used,
-- and keeps SELECT of it with the rest of the fund's columns it reads.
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

REVOKE UPDATE (fund_code) ON public.funds FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
