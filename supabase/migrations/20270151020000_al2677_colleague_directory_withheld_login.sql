-- AL-2677: the missionary colleague directory does not carry a withheld
-- colleague's login.
--
-- public.missionary_tenant_directory(integer, integer), the read behind the
-- missionary app's GET /api/missionaries, returns every worker of the
-- caller's organization with the login linked to the worker's Party
-- (linked_user_id), which the route passes on as profile.id. It never asked
-- whether the worker may be shown, so any missionary read the login id of a
-- colleague that is do-not-publish, restricted or high risk. The Phase 10
-- publication firewall (docs/prds/sitestacker-parity/
-- phase-10-sensitive-data-safety.md, user story 6) says a withheld worker
-- reaches anyone outside staff with its id and public name only, as the
-- donor gift list does from 20270151010000.
--
-- This replaces the body only, and in it only the linked_user_id column:
-- it is the linked login for a worker public.worker_is_publishable passes
-- and NULL for any other. The rows, their order, the id and display_name
-- (private.worker_public_name_for, the alias or NULL for a withheld worker)
-- and every check are develop's, line for line. The rule applies to every
-- row, the caller's own included: a withheld caller already holds its own
-- login, and no reader of the directory looks itself up in it. The
-- function's owner, postgres, holds EXECUTE on the predicate, so no grant
-- changes.
--
-- The signature, result type, owner, grants and marks (STABLE, PARALLEL
-- UNSAFE, SECURITY DEFINER, search_path = '') are develop's; the grants are
-- restated below as they stand. No table, index or caller changes. Locks:
-- the function's catalog row only; a statement already running keeps the
-- definition it started with.
--
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('public.missionary_tenant_directory(integer,integer)'::regprocedure)
--          LIKE '%public.worker_is_publishable(m) THEN link.user_id%' AS withholds_unpublishable_logins,
--        (SELECT p.proowner::regrole::text = 'postgres'
--                AND p.provolatile = 's'
--                AND p.proparallel = 'u'
--                AND p.prosecdef
--                AND p.proconfig = ARRAY['search_path=""']
--           FROM pg_catalog.pg_proc AS p
--          WHERE p.oid = 'public.missionary_tenant_directory(integer,integer)'::regprocedure) AS marks_kept,
--        pg_catalog.has_function_privilege('authenticated', 'public.missionary_tenant_directory(integer,integer)', 'EXECUTE')
--          AND NOT pg_catalog.has_function_privilege('anon', 'public.missionary_tenant_directory(integer,integer)', 'EXECUTE')
--          AND NOT pg_catalog.has_function_privilege('authenticated', 'public.worker_is_publishable(public.missionaries)', 'EXECUTE') AS grants_kept;
-- Check ends
--
-- Down: run
-- rollback_20270151020000_al2677_colleague_directory_withheld_login.sql as
-- the migrating postgres role. It restores the 20270138010000 definition.
-- No application build depends on the NULL login.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.missionary_tenant_directory(
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS TABLE(
  id UUID,
  linked_user_id UUID,
  display_name TEXT
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_tenant_id UUID;
  v_role authz.membership_role;
  v_assignment_id UUID;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'missionary directory requires authentication'
      USING ERRCODE = '42501';
  END IF;

  SELECT r.membership_id, r.tenant_id, r.role
    INTO v_assignment_id, v_tenant_id, v_role
    FROM authz.request_assignment() AS r;

  IF v_assignment_id IS NULL
     OR v_tenant_id IS NULL
     OR v_role IS DISTINCT FROM 'missionary'::authz.membership_role THEN
    RAISE EXCEPTION 'active missionary assignment required'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM public.tenants AS t
     WHERE t.id = v_tenant_id
       AND t.status = 'active'
  ) THEN
    RAISE EXCEPTION 'tenant is not active'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT m.id,
         CASE WHEN public.worker_is_publishable(m) THEN link.user_id END
           AS linked_user_id,
         private.worker_public_name_for(m.tenant_id, m.id) AS display_name
    FROM public.missionaries AS m
    LEFT JOIN LATERAL (
      SELECT al.user_id
        FROM public.account_links AS al
       WHERE al.tenant_id = m.tenant_id
         AND al.party_id = m.party_id
       ORDER BY al.created_at, al.user_id
       LIMIT 1
    ) AS link ON TRUE
   WHERE m.tenant_id = v_tenant_id
   ORDER BY m.created_at, m.id
   LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
   OFFSET GREATEST(0, COALESCE(p_offset, 0));
END;
$$;

REVOKE ALL ON FUNCTION public.missionary_tenant_directory(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.missionary_tenant_directory(INTEGER, INTEGER)
  TO authenticated;

COMMIT;
