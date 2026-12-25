-- AL-3702 (tasks 1.6 and 18.5): imports read the kind of this database without
-- asking accounting.
--
-- private.imports_environment() asked private.accounting_environment(). Without
-- accounting every import of people and gifts would have stopped (Books Never
-- Block Giving).
--
-- 1. private.environment_kind(), new: the kind that the environment marker holds
--    (disposable, shared or production), or null without a marker. It belongs to
--    nobody's domain. A definer outside the command schemas may not name platform
--    (the catalog gate), so it reads the marker through
--    private.environment_kind_marker(), an invoker only its owner may execute, as
--    private.is_disposable_environment() is for the media purge.
-- 2. private.imports_environment() and private.accounting_environment() ask it.
--    Both keep their signature, mode, owner, grants and every answer.
-- 3. private.accounting_environment_marker() stays as it is. Nothing calls it any
--    more, and a later contract migration can drop it.
--
-- Locks: none on any table. No row is read or written.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops
-- at its first CREATE FUNCTION with SQLSTATE 42723 (duplicate_function) and changes
-- nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.environment_kind()') IS NOT NULL;
--
-- Grants: docs/security/function-execute-grants/al-3702-environment-kind.md.
-- Down: rollback_20270357364759_al3702_environment_kind.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.environment_kind_marker()
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.environment_kind();
$$;

ALTER FUNCTION private.environment_kind_marker() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.environment_kind_marker()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.environment_kind()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.environment_kind_marker();
$$;

ALTER FUNCTION private.environment_kind() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.environment_kind()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.environment_kind() TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_environment()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT private.environment_kind();
$$;

CREATE OR REPLACE FUNCTION private.imports_environment()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_kind text := private.environment_kind();
BEGIN
  IF v_kind IS NULL THEN
    RAISE EXCEPTION 'imports: this database has no environment marker'
      USING ERRCODE = '55000';
  END IF;

  RETURN CASE v_kind WHEN 'production' THEN 'production' ELSE 'preview' END;
END;
$$;

COMMIT;
