-- Rollback of 20270357339800_al3702_accounting_entries.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied and after the application that calls these functions is rolled back. It
-- refuses while any entry was posted. It restores the body that 20270357312000 gave
-- private.accounting_account_is_used(uuid, uuid).
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.post_accounting_entry(UUID, UUID, JSONB, TEXT, UUID, UUID);
DROP FUNCTION public.preview_accounting_entry(UUID, UUID, JSONB);
DROP FUNCTION public.read_accounting_entry(UUID, UUID, UUID);
DROP FUNCTION public.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.post_accounting_entry(UUID, UUID, JSONB, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.preview_accounting_entry(UUID, UUID, JSONB);
DROP FUNCTION tenant_guard.read_accounting_entry(UUID, UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID);
RESET ROLE;
DROP FUNCTION private.native_entry_shown(private.accounting_entries, JSONB);
DROP FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID);
DROP FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB);
DROP FUNCTION private.native_entry_request(JSONB);

CREATE OR REPLACE FUNCTION private.accounting_account_is_used(p_tenant_id UUID, p_account_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT FALSE;
$$;

ALTER FUNCTION private.accounting_account_is_used(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_account_is_used(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_account_is_used(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_account_is_used(UUID, UUID) IS
  'Whether anything was ever posted to an account. No, until Core has journal entries. The slice that adds them replaces this function (AL-3702).';

DROP TABLE private.accounting_entry_lines;
DROP FUNCTION private.native_entry_content(private.accounting_entries, JSONB);
DROP TABLE private.accounting_entries;
DROP FUNCTION private.native_entry_reversed_lines(UUID, UUID);
DROP FUNCTION private.accounting_entry_complete();
DROP FUNCTION private.accounting_entry_closed();
DROP FUNCTION private.native_entry_role_problem(TEXT, TEXT);

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
