-- Rollback of 20270268080000_al575_deductibility_policy.sql (AL-575).
-- The three commands, the two readers and their helpers are dropped, and
-- private.donation_intake_lines_sealed() refuses every update again. The
-- columns, their checks, the answers people gave, the tenant_guard column
-- grants and the field_policies rows stay, so no answer is lost and
-- docs/security/field-policies/manifest.json still describes the database.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION public.set_fund_deductibility(UUID, UUID, JSONB, TEXT);
DROP FUNCTION public.set_deductibility_default(UUID, UUID, TEXT, TEXT);
DROP FUNCTION public.deductibility_defaults(UUID);
DROP FUNCTION public.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT);
DROP FUNCTION public.gift_deductibility_inputs(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.set_fund_deductibility(UUID, UUID, JSONB, TEXT);
DROP FUNCTION tenant_guard.set_deductibility_default(UUID, UUID, TEXT, TEXT);
DROP FUNCTION tenant_guard.deductibility_defaults(UUID);
DROP FUNCTION tenant_guard.set_gift_line_deductibility(UUID, UUID, JSONB, TEXT);
DROP FUNCTION tenant_guard.gift_deductibility_inputs(UUID, UUID);
DROP FUNCTION tenant_guard.log_deductibility(tenant_guard.command_context, TEXT, TEXT, UUID, JSONB);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.set_tenant_deductibility_default(UUID, TEXT);
DROP FUNCTION private.tenant_deductibility_default(UUID);
DROP FUNCTION private.read_deductibility_reason(TEXT);
DROP FUNCTION private.read_deductibility_answer(JSONB);
DROP FUNCTION private.deductibility_answer(TEXT, BIGINT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION private.donation_intake_lines_sealed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'donation_intake_lines_sealed'
    USING ERRCODE = '23514',
          DETAIL = 'An intake line is never changed or deleted.';
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
