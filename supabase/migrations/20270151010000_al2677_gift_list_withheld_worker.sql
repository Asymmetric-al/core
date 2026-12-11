-- AL-2677: a donor's gift list carries a withheld worker as its id, public
-- name and record dates only.
--
-- public.donor_own_donations(integer, integer), the read behind the donor
-- portal's gift list (GET /api/donations), built the same worker object for
-- every gift that names a worker: its tenant, field of service, funding goal,
-- current funding, approved public profile, public name, record dates and
-- the worker's login id. It never asked whether the worker may be shown, so a
-- donor who gave to a worker that is now do-not-publish, restricted or high
-- risk read that worker's field of service, funding figures and login id.
-- The audit C1 contract (docs/security/function-execute-grants/
-- al-2677-audit-c1-portals.md) and the Phase 10 publication firewall
-- (docs/prds/sitestacker-parity/phase-10-sensitive-data-safety.md, user
-- story 6) say a withheld worker reaches a donor with its id, public name and
-- created and updated times only. Only the retired GraphQL mapper applied
-- that rule.
--
-- This replaces the body only, and in it only the worker object. The worker
-- object for a worker public.worker_is_publishable passes is develop's, line
-- for line. For any other worker it carries the id, public.worker_public_name
-- (the alias or NULL for a withheld worker), created_at and updated_at, and
-- NULL for tenant_id, worker_public_profile, mission_field, funding_goal,
-- current_funding and profile, under the same keys, so every gift's worker
-- object has one shape. The rule is the one predicate,
-- public.worker_is_publishable: a worker whose Party is do_not_publish, or
-- whose security level is not standard or sensitive, or that has no Party
-- row, is withheld. The function's owner, postgres, holds EXECUTE on the
-- predicate, so no grant changes. tenant_id is NULL for a withheld worker
-- because the contract names only the id, public name and dates; the gift
-- row already carries the same tenant_id.
--
-- The signature, result type, owner, grants and marks (STABLE, PARALLEL
-- UNSAFE, SECURITY DEFINER, search_path = '') are develop's; the grants are
-- restated below as they stand. No table, index or caller changes. Locks:
-- the function's catalog row only; a statement already running keeps the
-- definition it started with.
--
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('public.donor_own_donations(integer,integer)'::regprocedure)
--          LIKE '%public.worker_is_publishable(m)%' AS withholds_unpublishable_workers,
--        (SELECT p.proowner::regrole::text = 'postgres'
--                AND p.provolatile = 's'
--                AND p.proparallel = 'u'
--                AND p.prosecdef
--                AND p.proconfig = ARRAY['search_path=""']
--           FROM pg_catalog.pg_proc AS p
--          WHERE p.oid = 'public.donor_own_donations(integer,integer)'::regprocedure) AS marks_kept,
--        pg_catalog.has_function_privilege('authenticated', 'public.donor_own_donations(integer,integer)', 'EXECUTE')
--          AND NOT pg_catalog.has_function_privilege('anon', 'public.donor_own_donations(integer,integer)', 'EXECUTE')
--          AND NOT pg_catalog.has_function_privilege('authenticated', 'public.worker_is_publishable(public.missionaries)', 'EXECUTE') AS grants_kept;
-- Check ends
--
-- Down: roll the application back to a build that does not depend on the
-- withheld worker's shape, then run
-- rollback_20270151010000_al2677_gift_list_withheld_worker.sql as the
-- migrating postgres role. It restores the 20270138010000 definition.

BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.donor_own_donations(
  p_limit INTEGER DEFAULT 20,
  p_offset INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_scope RECORD;
  v_profile JSONB;
  v_rows JSONB;
BEGIN
  SELECT s.out_tenant_id AS tenant_id,
         s.out_user_id AS user_id,
         s.out_assignment_id AS assignment_id,
         s.out_donor_id AS donor_id
    INTO v_scope
    FROM private.require_caller_donor_scope() AS s;

  IF v_scope.donor_id IS NULL THEN
    RETURN '[]'::JSONB;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'id', pr.id,
           'email', pr.email,
           'first_name', pr.first_name,
           'last_name', pr.last_name,
           'full_name', pr.full_name,
           'display_name', pr.display_name,
           'avatar_url', pr.avatar_url
         )
    INTO v_profile
    FROM public.profiles AS pr
   WHERE pr.user_id = v_scope.user_id
      OR pr.id = v_scope.user_id
   ORDER BY (pr.user_id IS NOT DISTINCT FROM v_scope.user_id) DESC
   LIMIT 1;

  SELECT COALESCE(
    pg_catalog.jsonb_agg(row_obj ORDER BY created_at DESC, id),
    '[]'::JSONB
  )
    INTO v_rows
    FROM (
      SELECT d.id,
             d.created_at,
             pg_catalog.jsonb_build_object(
               'id', d.id,
               'tenant_id', d.tenant_id,
               'donor_id', d.donor_id,
               'missionary_id', d.missionary_id,
               'fund_id', d.fund_id,
               'amount', d.amount,
               'refund_amount', d.refund_amount,
               'currency', d.currency,
               'status', d.status,
               'donation_type', d.donation_type,
               'payment_method', d.payment_method,
               'is_recurring', d.is_recurring,
               'recurring_interval', d.recurring_interval,
               'gift_date', d.gift_date,
               'processed_at', d.processed_at,
               'completed_at', d.completed_at,
               'failed_at', d.failed_at,
               'refunded_at', d.refunded_at,
               'is_anonymous', d.is_anonymous,
               'intake_format', d.intake_format,
               'created_at', d.created_at,
               'updated_at', d.updated_at,
               'donor', pg_catalog.jsonb_build_object(
                 'id', v_scope.donor_id,
                 'profile', v_profile
               ),
               'missionary', CASE
                 WHEN m.id IS NOT NULL AND public.worker_is_publishable(m) THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', m.tenant_id,
                   'worker_public_profile', public.worker_public_profile(m),
                   'mission_field', m.mission_field,
                   'funding_goal', m.funding_goal,
                   'current_funding', m.current_funding,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', CASE
                     WHEN ml.user_id IS NOT NULL THEN pg_catalog.jsonb_build_object('id', ml.user_id)
                     ELSE NULL
                   END
                 )
                 WHEN m.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'id', m.id,
                   'tenant_id', NULL,
                   'worker_public_profile', NULL,
                   'mission_field', NULL,
                   'funding_goal', NULL,
                   'current_funding', NULL,
                   'created_at', m.created_at,
                   'updated_at', m.updated_at,
                   'worker_public_name', public.worker_public_name(m),
                   'profile', NULL
                 )
                 ELSE NULL
               END
             ) AS row_obj
        FROM public.donations AS d
        LEFT JOIN public.missionaries AS m
          ON m.tenant_id = d.tenant_id
         AND m.id = d.missionary_id
        LEFT JOIN LATERAL (
          SELECT al.user_id
            FROM public.account_links AS al
           WHERE al.tenant_id = m.tenant_id
             AND al.party_id = m.party_id
           ORDER BY al.created_at, al.user_id
           LIMIT 1
        ) AS ml ON m.id IS NOT NULL
       WHERE d.tenant_id = v_scope.tenant_id
         AND d.donor_id = v_scope.donor_id
         AND NOT (
           d.intake_format = 'line_based'
           AND EXISTS (
             SELECT 1
               FROM public.staged_gift_holds AS h
              WHERE h.tenant_id = d.tenant_id
                AND h.donation_id = d.id
                AND h.resolved_at IS NULL
                AND h.reason IN ('name_mismatch', 'possible_duplicate')
           )
         )
       ORDER BY d.created_at DESC, d.id
       LIMIT GREATEST(0, LEAST(COALESCE(p_limit, 20), 200))
       OFFSET GREATEST(0, COALESCE(p_offset, 0))
    ) AS sub;

  RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.donor_own_donations(INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.donor_own_donations(INTEGER, INTEGER)
  TO authenticated;

COMMIT;
