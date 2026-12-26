-- Rollback for 20270357366110_al3702_environment_kind.sql: imports and accounting
-- ask private.accounting_environment_marker() again, as before. No row is read or
-- written.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.accounting_environment()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.accounting_environment_marker();
$$;

CREATE OR REPLACE FUNCTION private.imports_environment()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_kind text := private.accounting_environment();
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'imports: this database has no environment marker'
      USING ERRCODE = '55000';
  END IF;

  RETURN CASE v_kind WHEN 'production' THEN 'production' ELSE 'preview' END;
END;
$$;

DROP FUNCTION private.environment_kind();
DROP FUNCTION private.environment_kind_marker();

COMMIT;
