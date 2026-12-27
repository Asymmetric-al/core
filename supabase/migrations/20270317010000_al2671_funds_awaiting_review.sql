-- AL-2671 / FR-71, FR-85(a): the staff organization funds summary can read the
-- gifts awaiting review.
--
-- GET /api/admin/organization-funds/summary answered 500 to every
-- staff member. It read staged_gifts.currency, filtered on intake_format, on
-- the caller's session; authenticated holds neither column, so PostgreSQL
-- refused the statement (42501). It also paged that read by OFFSET
-- while approvals moved gifts out of the set, so gifts past the first page
-- could be skipped.
--
-- public.staff_organization_funds_awaiting_review() answers both in one
-- statement, on one snapshot: for each active organization fund of the
-- caller's organization, the number of line-based gifts awaiting review,
-- the exact sum of their lines to that fund in cents, and the currencies
-- of those gifts. amount_cents is null where the gifts are in more than
-- one currency, because their sum would mean nothing. A fund with no gift
-- awaiting review has no element. The answer is one jsonb value, so the
-- Data API's row cap cannot cut it. No column grant on staged_gifts or
-- staged_gift_allocations changes.
--
-- It is SECURITY DEFINER because those columns stay closed to
-- authenticated. It takes no argument: the organization is the one the
-- request's assignment resolves to, and the caller must be staff there
-- (authz.staff_read) and hold admin.reports.view, the route's capability.
--
-- Locks: none on a table. No row is read or written.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first CREATE
-- (public.staff_organization_funds_awaiting_review, 42723). This file has
-- committed when this read-only check is true: SELECT
-- to_regprocedure('public.staff_organization_funds_awaiting_review()') IS NOT NULL.
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270317010000, in place of the section's own.
--
-- Down: rollback_20270317010000_al2671_funds_awaiting_review.sql drops the
-- function. Revert the admin app first: it calls it.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.staff_organization_funds_awaiting_review()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
BEGIN
  v_tenant_id := authz.current_tenant_id();

  IF v_tenant_id IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.reports.view') IS NOT TRUE THEN
    RAISE EXCEPTION 'Staff report access is required in the selected organization.'
      USING ERRCODE = '42501';
  END IF;

  RETURN (
    WITH per_fund AS (
      SELECT f.id AS fund_id,
             count(DISTINCT g.id) AS gift_count,
             sum(a.amount) AS amount_cents,
             array_agg(DISTINCT lower(g.currency) COLLATE "C"
                       ORDER BY lower(g.currency) COLLATE "C") AS currencies
        FROM public.staged_gifts AS g
        JOIN public.staged_gift_allocations AS a
          ON a.tenant_id = g.tenant_id
         AND a.staged_gift_id = g.id
        JOIN public.funds AS f
          ON f.tenant_id = a.tenant_id
         AND f.id = a.fund_id
       WHERE g.tenant_id = v_tenant_id
         AND g.intake_format = 'line_based'
         AND g.status IN ('received', 'needs_review', 'ready_to_post')
         AND a.amount > 0
         AND f.fund_kind = 'organization'
         AND f.system_purpose IS NULL
         AND f.is_active
       GROUP BY f.id
    )
    SELECT COALESCE(
             jsonb_agg(
               jsonb_build_object(
                 'fund_id', p.fund_id,
                 'gift_count', p.gift_count,
                 'amount_cents', CASE WHEN cardinality(p.currencies) = 1 THEN p.amount_cents END,
                 'currencies', p.currencies
               )
               ORDER BY p.fund_id
             ),
             '[]'::jsonb
           )
      FROM per_fund AS p
  );
END;
$function$;

ALTER FUNCTION public.staff_organization_funds_awaiting_review() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_organization_funds_awaiting_review()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_organization_funds_awaiting_review() TO authenticated;

COMMENT ON FUNCTION public.staff_organization_funds_awaiting_review() IS
  'The caller''s organization: per active organization fund, the line-based gifts awaiting review (count, exact cents, currencies). Staff holding admin.reports.view only.';

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');

COMMIT;
