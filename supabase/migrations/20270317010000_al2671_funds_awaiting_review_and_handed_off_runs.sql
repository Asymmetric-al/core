-- AL-2671 / FR-71, FR-85(a), FR-72: the staff organization funds summary can
-- read the gifts awaiting review, and Workflow runs stops calling handed-off
-- work "running".
--
-- FR-71. GET /api/admin/organization-funds/summary answered 500 to every
-- staff member. It read staged_gifts.currency, filtered on intake_format, on
-- the caller's session; authenticated holds neither column, so PostgreSQL
-- refused the statement (42501). FR-85(a): it also paged that read by OFFSET
-- while approvals moved gifts out of the set, so gifts past the first page
-- could be skipped.
--
-- 1. public.staff_organization_funds_awaiting_review() answers both in one
--    statement, on one snapshot: for each active organization fund of the
--    caller's organization, the number of line-based gifts awaiting review,
--    the exact sum of their lines to that fund in cents, and the currencies
--    of those gifts. amount_cents is null where the gifts are in more than
--    one currency, because their sum would mean nothing. A fund with no gift
--    awaiting review has no element. The answer is one jsonb value, so the
--    Data API's row cap cannot cut it. No column grant on staged_gifts or
--    staged_gift_allocations changes.
--
--    It is SECURITY DEFINER because those columns stay closed to
--    authenticated. It takes no argument: the organization is the one the
--    request's assignment resolves to, and the caller must be staff there
--    (authz.staff_read) and hold admin.reports.view, the route's capability.
--
-- FR-72. public.admin_workflow_run_summaries() knows the outcome of three
-- record types: gift recoveries, stored Stripe events and inbound emails.
-- Every other dispatched run fell through to 'processing', so an invitation
-- that was mailed and accepted, or a receipt that was sent again, read
-- "Running" for good.
--
-- 2. public.staff_workflow_run_summaries() is that function as the replayed
--    catalog holds it, with one more branch: a dispatched run whose outcome
--    no record here tells is 'handed_off'. 'processing' is left to a run
--    being dispatched and to a record that says it is still in work. The
--    guard, the tenant condition on every table, the 50-row limit and the
--    columns are unchanged.
--
-- public.admin_workflow_run_summaries() is not replaced. The running release
-- reads it and refuses a whole answer that holds a state it does not know,
-- so returning 'handed_off' from it would take Workflow runs down between
-- this migration and the promotion of the new code, and again after an app
-- rollback. A later contract migration drops it once no running release
-- calls it.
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
-- Down: rollback_20270317010000_al2671_funds_awaiting_review_and_handed_off_runs.sql
-- drops the two functions. Revert the admin app first: it calls both.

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

CREATE FUNCTION public.staff_workflow_run_summaries()
RETURNS TABLE(dispatch_request_id uuid, product_area text, workflow_name text, subject_type text, subject_id text, state text, attempts integer, last_error_code text, created_at timestamp with time zone, dispatched_at timestamp with time zone)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('admin.dashboard.access')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workflow summaries require Mission Control dashboard access in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    WITH recent AS (
      SELECT r.id, r.tenant_id, r.product_area, r.workflow_name,
             r.subject_type, r.subject_id, r.status, r.dispatch_attempts,
             r.last_error_code, r.created_at, r.dispatched_at
        FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_tenant_id
       ORDER BY r.created_at DESC
       LIMIT 50
    )
    SELECT r.id,
           r.product_area,
           r.workflow_name,
           r.subject_type,
           r.subject_id,
           CASE
             WHEN r.status = 'dispatched' AND saga.found THEN
               CASE saga.status
                 WHEN 'completed' THEN 'completed'
                 WHEN 'dead_letter' THEN 'dead_letter'
                 WHEN 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND stripe.found THEN
               CASE
                 WHEN stripe.status IN ('processed', 'ignored') THEN 'completed'
                 WHEN stripe.status = 'dead_letter' THEN 'dead_letter'
                 WHEN stripe.status = 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND inbound.found THEN
               CASE
                 WHEN inbound.support_message_id IS NOT NULL THEN 'completed'
                 WHEN inbound.review_held THEN 'action_required'
                 WHEN inbound.body_retrieval_status = 'failed' THEN 'failed'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' THEN 'handed_off'
             WHEN r.status = 'dead_letter' THEN 'dead_letter'
             WHEN r.status = 'failed' THEN 'retrying'
             WHEN r.status = 'pending' THEN 'dispatching'
             ELSE 'processing'
           END,
           r.dispatch_attempts,
           r.last_error_code,
           r.created_at,
           r.dispatched_at
      FROM recent AS r
      LEFT JOIN LATERAL (
        SELECT true AS found, o.status
          FROM public.donation_saga_outbox AS o
         WHERE r.subject_type = 'donation_saga_outbox'
           AND o.tenant_id = r.tenant_id
           AND o.id::TEXT = r.subject_id
         LIMIT 1
      ) AS saga ON true
      LEFT JOIN LATERAL (
        SELECT true AS found, e.processing_status AS status
          FROM public.stripe_raw_events AS e
         WHERE r.subject_type = 'stripe_raw_event'
           AND e.tenant_id = r.tenant_id
           AND e.id::TEXT = r.subject_id
         LIMIT 1
      ) AS stripe ON true
      LEFT JOIN LATERAL (
        SELECT true AS found,
               i.support_message_id,
               i.body_retrieval_status,
               EXISTS (
                 SELECT 1
                   FROM public.support_inbound_routing_reviews AS v
                  WHERE v.tenant_id = i.tenant_id
                    AND v.inbound_email_id = i.id
                    AND v.status = 'pending'
               ) AS review_held
          FROM public.email_inbound_messages AS i
         WHERE r.subject_type = 'email_inbound_message'
           AND i.tenant_id = r.tenant_id
           AND i.id::TEXT = r.subject_id
         LIMIT 1
      ) AS inbound ON true
     ORDER BY r.created_at DESC;
END;
$function$;

ALTER FUNCTION public.staff_workflow_run_summaries() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_workflow_run_summaries()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_workflow_run_summaries() TO authenticated;

COMMENT ON FUNCTION public.staff_workflow_run_summaries() IS
  'The caller''s organization: its 50 latest workflow runs with their staff-facing state. A dispatched run whose outcome no record tells is handed_off. Supersedes admin_workflow_run_summaries().';

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');

COMMIT;
