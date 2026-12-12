-- Restore the 20270138010000 definition of public.donor_own_donations, which
-- builds the same worker object for every gift whatever the worker's
-- publication. Run it as the migrating postgres role, after the application
-- is back on a build that does not depend on the withheld worker's shape.
-- Owner, grants and marks stay as they are.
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
                 WHEN m.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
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
