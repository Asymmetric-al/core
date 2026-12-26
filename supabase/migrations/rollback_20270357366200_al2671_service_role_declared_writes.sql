-- Rollback for 20270357366200_al2671_service_role_declared_writes.sql
-- service_role gets back exactly the writes that file took. They came only
-- from the default privileges of postgres in public, so this file reads those:
-- a hosted database, whose defaults give service_role INSERT, UPDATE and
-- DELETE, gets them back, and a plain replay, whose defaults give it SELECT
-- only, gets nothing it did not hold before.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  taken record;
BEGIN
  FOR taken IN
    SELECT t.name, p.privilege
      FROM (VALUES
        ('contribution_refund_attempts', ARRAY['DELETE']),
        ('eve_model_policies', ARRAY['INSERT', 'UPDATE', 'DELETE']),
        ('eve_model_budget_overrides', ARRAY['INSERT', 'UPDATE', 'DELETE']),
        ('eve_shared_context_claims', ARRAY['UPDATE', 'DELETE']),
        ('eve_shared_context_conflicts', ARRAY['UPDATE', 'DELETE']),
        ('eve_shared_context_resolutions', ARRAY['UPDATE', 'DELETE'])
      ) AS t (name, privileges)
     CROSS JOIN LATERAL unnest(t.privileges) AS p (privilege)
     WHERE EXISTS (
       SELECT 1
         FROM pg_catalog.pg_default_acl AS d
        CROSS JOIN LATERAL pg_catalog.aclexplode(d.defaclacl) AS a
        WHERE d.defaclrole = 'postgres'::regrole
          AND d.defaclnamespace IN ('public'::regnamespace, 0)
          AND d.defaclobjtype = 'r'
          AND a.grantee = 'service_role'::regrole
          AND a.privilege_type = p.privilege
     )
  LOOP
    EXECUTE pg_catalog.format(
      'GRANT %s ON TABLE public.%I TO service_role',
      taken.privilege, taken.name);
  END LOOP;
END $$;

COMMIT;
