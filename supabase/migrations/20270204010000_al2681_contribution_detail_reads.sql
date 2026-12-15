-- AL-2681 / AL-2671. Let the staff gift detail
-- (GET /api/admin/contribution-operations/[contributionId]) read on the
-- caller's session under row security instead of the service role.
--
-- 1. public.staff_staged_gift_holds(p_staged_gift_id uuid): a caller-checked
--    reader of one staged gift's holds. It takes the organization from
--    authz.current_tenant_id(), never from an argument, and raises 42501
--    unless the request's one assignment is staff of that organization
--    holding admin.gifts.manage. A gift of another organization, a gift that
--    does not exist and NULL all answer no rows, the same as a gift with no
--    holds. public.staged_gift_holds keeps no policy and no grant for
--    authenticated.
-- 2. Column grants the detail reads on the session that today's grants lack:
--    GRANT SELECT (adjustment_type, reason, actor_profile_id, source_surface)
--      ON public.contribution_adjustments TO authenticated;
--    GRANT SELECT (line_number) ON public.staged_gift_allocations TO authenticated;
--    Rows stay limited by each table's existing staff read policy (the
--    caller's own organization and authz.staff_read()), so a donor or worker
--    session reads no row of either table.
--
-- Expand only: one new function, five column grants, no policy change, no
-- row change, nothing dropped or revoked from a role that holds it today.
--
-- Locks: read on a replay of every migration, CREATE FUNCTION, ALTER
-- FUNCTION OWNER, REVOKE/GRANT on the new function and the column GRANTs
-- take no lock on any table: pg_locks shows only AccessShareLock on system
-- catalogs and object locks on the new function and on the two tables'
-- pg_attribute rows while they are rewritten. Reads and writes of
-- public.contribution_adjustments, public.staged_gift_allocations and
-- public.staged_gift_holds are not blocked.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('public.staff_staged_gift_holds(uuid)') IS NOT NULL
--    AND has_column_privilege('authenticated', 'public.staged_gift_allocations'::regclass, 'line_number', 'SELECT')
--    AND has_column_privilege('authenticated', 'public.contribution_adjustments'::regclass, 'source_surface', 'SELECT');
-- Check ends
-- Expected: true.
--
-- A fee-cover line (staged_gift_allocations.is_fee_cover, or a posted line
-- that carries it) is labelled "Fee cover" with no designation issue. A line
-- on any other system-purpose fund, which staff cannot read, keeps the
-- General Fund fallback and its unknown-fund issue, the same as in the
-- contribution list.
--
-- Down: after it, the new release's detail GET fails: it calls
-- public.staff_staged_gift_holds(uuid) and selects the five columns on the
-- caller's session, and both are gone, so the detail of every gift that
-- exists answers 500 Internal error (its adjustments read is refused).
-- Roll back the application first, so no reader calls the function or
-- selects the five columns on the session, then run as the migrating
-- postgres role:
-- Down begins
-- BEGIN;
-- DROP FUNCTION IF EXISTS public.staff_staged_gift_holds(uuid);
-- REVOKE SELECT (adjustment_type, reason, actor_profile_id, source_surface) ON public.contribution_adjustments FROM authenticated;
-- REVOKE SELECT (line_number) ON public.staged_gift_allocations FROM authenticated;
-- COMMIT;
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.staff_staged_gift_holds(p_staged_gift_id uuid)
RETURNS TABLE(
  id uuid,
  reason text,
  created_at timestamptz,
  resolved_at timestamptz,
  resolution_reason text
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT h.id,
         h.reason,
         h.created_at,
         h.resolved_at,
         h.resolution_reason
    FROM public.staged_gift_holds AS h
   WHERE h.tenant_id = v_tenant_id
     AND h.staged_gift_id = p_staged_gift_id
   ORDER BY h.created_at ASC, h.id ASC;
END;
$function$;

ALTER FUNCTION public.staff_staged_gift_holds(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_staged_gift_holds(uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.staff_staged_gift_holds(uuid) TO authenticated;

GRANT SELECT (adjustment_type, reason, actor_profile_id, source_surface)
  ON public.contribution_adjustments TO authenticated;
GRANT SELECT (line_number)
  ON public.staged_gift_allocations TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
