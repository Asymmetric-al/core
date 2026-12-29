-- AL-2266. Membership readers and the mail gateway view rely on
-- bypassing owners. Take ACCESS EXCLUSIVE on authz.memberships alone.
-- Recurring giving and account claims read the two tables in opposite orders,
-- so forcing both in one transaction could deadlock with a live request.
--
-- Down: rollback_20270357366615_force_rls_memberships.sql keeps RLS enabled.
--
-- Recovery. A second run succeeds unchanged. This check returns true after commit.
-- Check begins
-- SELECT relrowsecurity AND relforcerowsecurity FROM pg_catalog.pg_class
-- WHERE oid = 'authz.memberships'::regclass;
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
    WHERE c.oid = 'authz.memberships'::regclass
      AND NOT (r.rolsuper OR r.rolbypassrls)
    UNION ALL
    SELECT DISTINCT format('view %s (owner %I)', v.oid::regclass, r.rolname)
    FROM pg_catalog.pg_depend d
    JOIN pg_catalog.pg_rewrite w ON w.oid = d.objid
    JOIN pg_catalog.pg_class v ON v.oid = w.ev_class
    JOIN pg_catalog.pg_roles r ON r.oid = v.relowner
    WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
      AND d.refclassid = 'pg_catalog.pg_class'::regclass
      AND d.refobjid = 'authz.memberships'::regclass
      AND v.relkind = 'v' AND w.rulename = '_RETURN'
      AND NOT EXISTS (
        SELECT FROM pg_catalog.pg_options_to_table(v.reloptions)
        WHERE option_name = 'security_invoker' AND option_value::boolean
      )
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

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
    WHERE c.oid = 'authz.memberships'::regclass
      AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND c.relforcerowsecurity
      AND a.attname = 'tenant_id' AND a.attnum > 0 AND NOT a.attisdropped
  ) THEN
    RAISE EXCEPTION 'Expected ENABLE and FORCE on authz.memberships';
  END IF;
END
$$;
COMMIT;
