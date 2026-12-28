-- AL-2266. Both tables already have RLS. The membership readers and the
-- trigger and functions that maintain donor email provenance run as postgres.
-- FORCE must leave those owners able to see the rows. Each ALTER takes an
-- ACCESS EXCLUSIVE lock for a catalog change only. No data or grants change.
--
-- Down: rollback_20270357366605_force_rls_memberships_and_provenance.sql
-- restores NO FORCE on these two tables only.
--
-- Recovery. A second run succeeds unchanged. This check returns true after commit.
-- Check begins
-- SELECT count(*) = 2 AND bool_and(relrowsecurity AND relforcerowsecurity)
-- FROM pg_catalog.pg_class
-- WHERE oid IN ('authz.memberships'::regclass, 'private.donor_email_provenance'::regclass);
-- Check ends
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- precondition:begin
DO $$
DECLARE
  violations text;
BEGIN
  SELECT string_agg(object_name, ', ' ORDER BY object_name) INTO violations
  FROM (
    SELECT format('table %s (owner %I)', c.oid::regclass, r.rolname) AS object_name
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_roles r ON r.oid = c.relowner
    WHERE c.oid IN ('authz.memberships'::regclass, 'private.donor_email_provenance'::regclass)
      AND NOT (r.rolsuper OR r.rolbypassrls)
    UNION ALL
    SELECT format('function %s (owner %I)', p.oid::regprocedure, r.rolname)
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_roles r ON r.oid = p.proowner
    WHERE p.prosecdef
      AND n.nspname IN ('public', 'authz', 'document_cutover', 'private', 'platform', 'tenant_guard')
      AND NOT (n.nspname = 'tenant_guard' AND r.rolname = 'tenant_guard')
      AND NOT (r.rolsuper OR r.rolbypassrls)
  ) AS invalid;
  IF violations IS NOT NULL THEN
    RAISE EXCEPTION 'FORCE requires an owner with BYPASSRLS or superuser rights: %', violations;
  END IF;
END
$$;
-- precondition:end

ALTER TABLE authz.memberships FORCE ROW LEVEL SECURITY;
ALTER TABLE private.donor_email_provenance FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF (SELECT count(*)
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
      WHERE c.oid IN ('authz.memberships'::regclass, 'private.donor_email_provenance'::regclass)
        AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND c.relforcerowsecurity
        AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped) <> 2 THEN
    RAISE EXCEPTION 'Expected ENABLE and FORCE on authz.memberships and private.donor_email_provenance';
  END IF;
END
$$;
COMMIT;
