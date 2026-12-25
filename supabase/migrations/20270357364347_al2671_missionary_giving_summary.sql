-- AL-2671: missionary Analytics and the giving figures on missionary Home read
-- one short answer, and no longer download every gift of the last 25 months.
--
--   * public.missionary_giving_summary(timestamptz, date), new: for the calling
--     missionary, the completed giving since a moment, added up per gift date,
--     kind and currency; and for the 12 whole months up to the given month, the
--     number of gifts, the middle gift, and how many named partners of the 12
--     months before gave again.
--
-- The gifts and their figures are those the application added up itself:
-- private.worker_posted_gifts for posted gifts, and
-- public.missionary_own_legacy_gifts, which owns the rules for corrected older
-- gifts, less their refunds. A partner counts only where the gift is not
-- anonymous and private.donor_named_to_worker names the partner. No partner id
-- leaves the database.
--
-- The organization and the worker come only from
-- private.require_caller_missionary_worker().
--
-- Nothing is replaced and no row is touched. The running release does not call
-- this function. No table is locked. The file stops, and creates nothing, while
-- private.worker_posted_gifts is missing: the migration of missionary Home,
-- which creates it, goes first.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION (42723). This file has committed when this read-only
-- check is true:
-- Check begins
-- SELECT count(*) = 1
--        AND bool_and(pg_get_userbyid(p.proowner) = 'postgres')
--        AND bool_and(NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
--        AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE')) AS committed
--   FROM pg_proc AS p
--  WHERE p.oid = to_regprocedure('public.missionary_giving_summary(timestamptz, date)');
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing"). If it is false, nothing
-- was created: run this file again.
--
-- Grants: docs/security/function-execute-grants/al-2671-missionary-giving-summary.md.
-- Down: run this file's rollback_ file as the migrating postgres role, after the
-- release that calls the reader is no longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

DO $guard$
BEGIN
  IF to_regprocedure('private.worker_posted_gifts(uuid, uuid, date, integer)') IS NULL THEN
    RAISE EXCEPTION 'Apply the migration that creates private.worker_posted_gifts first.'
      USING ERRCODE = '42883';
  END IF;
END
$guard$;

CREATE FUNCTION public.missionary_giving_summary(p_since timestamptz, p_month date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_month timestamp := pg_catalog.date_trunc('month', p_month::timestamp);
  v_before date := v_month - INTERVAL '23 months';
  v_lately date := v_month - INTERVAL '11 months';
  v_until date := v_month + INTERVAL '1 month';
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_since IS NULL OR p_month IS NULL THEN
    RAISE EXCEPTION 'Say from when, and up to which month.'
      USING ERRCODE = '22023';
  END IF;

  RETURN (
    WITH gift AS MATERIALIZED (
      SELECT posted.donor_id,
             posted.gift_date,
             posted.currency,
             CASE WHEN posted.is_recurring THEN 'recurring' ELSE 'one_time' END AS kind,
             posted.amount_cents AS cents
        FROM private.worker_posted_gifts(
               v_tenant_id, v_worker_id, (p_since AT TIME ZONE 'UTC')::date, NULL
             ) AS posted
      UNION ALL
      SELECT legacy.donor_id,
             legacy.gift_date,
             legacy.currency,
             legacy.donation_type,
             legacy.amount - GREATEST(0::bigint, legacy.refund_amount)
        FROM public.missionary_own_legacy_gifts() AS legacy
       WHERE legacy.status = 'completed'
         AND legacy.created_at >= p_since
         AND legacy.amount > GREATEST(0::bigint, legacy.refund_amount)
    ),
    day AS (
      SELECT gift.gift_date,
             gift.kind,
             gift.currency,
             pg_catalog.sum(gift.cents)::bigint AS cents
        FROM gift
       GROUP BY gift.gift_date, gift.kind, gift.currency
    ),
    giver AS (
      SELECT gift.donor_id,
             pg_catalog.bool_or(gift.gift_date >= v_lately) AS again
        FROM gift
       WHERE gift.donor_id IS NOT NULL
         AND gift.gift_date >= v_before
         AND gift.gift_date < v_until
       GROUP BY gift.donor_id
      HAVING pg_catalog.bool_or(gift.gift_date < v_lately)
    )
    SELECT pg_catalog.jsonb_build_object(
             'days', COALESCE(
               (SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(day)
                         ORDER BY day.gift_date, day.kind, day.currency)
                  FROM day),
               '[]'::jsonb
             ),
             'year', (
               SELECT pg_catalog.jsonb_build_object(
                        'gift_count', pg_catalog.count(*),
                        'median_cents', pg_catalog.round(
                          (pg_catalog.percentile_cont(0.5)
                             WITHIN GROUP (ORDER BY gift.cents))::numeric
                        )
                      )
                 FROM gift
                WHERE gift.gift_date >= v_lately
                  AND gift.gift_date < v_until
             ) || (
               SELECT pg_catalog.jsonb_build_object(
                        'partners_before', pg_catalog.count(*),
                        'partners_again', pg_catalog.count(*) FILTER (WHERE giver.again)
                      )
                 FROM giver
                 JOIN public.donors AS donor
                   ON donor.tenant_id = v_tenant_id
                  AND donor.id = giver.donor_id
                WHERE private.donor_named_to_worker(donor, v_worker_id)
             )
           )
  );
END;
$function$;

ALTER FUNCTION public.missionary_giving_summary(timestamptz, date) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_giving_summary(timestamptz, date)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_giving_summary(timestamptz, date) TO authenticated;

COMMENT ON FUNCTION public.missionary_giving_summary(timestamptz, date) IS
  'AL-2671: the calling missionary''s completed giving per day, kind and currency, and the last 12 months'' gift count, middle gift and returning partners.';

NOTIFY pgrst, 'reload schema';

COMMIT;
