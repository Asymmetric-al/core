-- AL-2671. Monthly partners and committed amount for a missionary.
--
-- Home and Partners counted recurring support from donor_pledges only. Since
-- monthly gifts are saved as recurring commitments, no new gift reached them.
-- One reader now counts both, and answers three things: giver_count, the
-- monthly amount per currency, and which partners give monthly.
--
-- What counts, as on the donor's own page and the worker's partner panel:
--   a commitment that is active, past_due or stop_pending, whose giver needs
--   no proof, by each of its lines that goes to the worker or to a fund of the
--   worker, never the fee line. A paused gift stays active and counts;
--   at the amount the provider charges now, else the newest one signed up for;
--   and each giver's newest active recurring pledge, by the rule of
--   missionary_own_pledge_rows, at the full precision of created_at.
--
-- Givers. A commitment the giver made without a name is a giver of its own,
-- beside what the same donor gives by name. One without a donor record counts
-- by itself. giver_count and the amounts depend on the gifts alone: naming or
-- not naming a partner to the worker does not change them. named_donor_ids
-- holds only donors that private.donor_named_to_worker admits, and only for
-- gifts made by name. p_donor_ids narrows that list and nothing else.
--
-- The tenant and the worker come only from
-- private.require_caller_missionary_worker(). The amount is summed at its
-- yearly value and rounded once, to the nearest smallest unit.
--
-- Nothing is replaced and no row is touched. The running release does not call
-- either function. Lock: SHARE on recurring_lines for its one new index.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE INDEX (42P07). This file has committed when this read-only
-- check is true:
-- Check begins
-- SELECT to_regclass('public.recurring_lines_worker_groups') IS NOT NULL
--   AND (SELECT count(*) = 2
--               AND bool_and(pg_get_userbyid(p.proowner) = 'postgres')
--               AND bool_and(p.prosecdef = (n.nspname = 'public'))
--               AND bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE') = (n.nspname = 'public'))
--               AND bool_and(NOT has_function_privilege('anon', p.oid, 'EXECUTE'))
--          FROM pg_proc AS p
--          JOIN pg_namespace AS n ON n.oid = p.pronamespace
--         WHERE p.oid IN (to_regprocedure('public.missionary_monthly_support(uuid[])'),
--                         to_regprocedure('private.worker_monthly_lines(uuid,uuid)')));
-- Check ends
-- If it is true, add the ledger row (docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing"). If it is false, nothing
-- was created: run this file again.
-- Down: run rollback_20270357295000_al2671_missionary_monthly_support.sql as
-- the migrating postgres role, after the release that calls the reader is no
-- longer serving.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = '';

CREATE INDEX recurring_lines_worker_groups
  ON public.recurring_lines (tenant_id, missionary_id, group_id)
  WHERE missionary_id IS NOT NULL;

CREATE FUNCTION private.worker_monthly_lines(p_tenant_id uuid, p_worker_id uuid)
RETURNS TABLE (
  unnamed_gift boolean,
  giver_id uuid,
  named_donor_id uuid,
  currency text,
  annual_cents numeric
)
LANGUAGE sql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH own_lines AS MATERIALIZED (
    SELECT line.id, line.group_id
      FROM public.recurring_lines AS line
     WHERE line.tenant_id = p_tenant_id
       AND line.missionary_id = p_worker_id
       AND line.status = 'active'
       AND NOT line.is_fee_cover
    UNION ALL
    SELECT line.id, line.group_id
      FROM public.funds AS fund
      JOIN public.recurring_lines AS line
        ON line.tenant_id = fund.tenant_id
       AND line.fund_id = fund.id
     WHERE fund.tenant_id = p_tenant_id
       AND fund.missionary_id = p_worker_id
       AND line.status = 'active'
       AND NOT line.is_fee_cover
  ), commitments AS (
    SELECT gift.id AS source_id,
           gift.donor_id,
           gift.is_anonymous AS unnamed_gift,
           gift.currency,
           amount.cents::numeric * 12 AS annual_cents
      FROM own_lines AS own
      JOIN public.recurring_groups AS gift
        ON gift.tenant_id = p_tenant_id
       AND gift.id = own.group_id
     CROSS JOIN LATERAL (
       SELECT COALESCE(item.active_cents, term.amount_cents) AS cents
         FROM public.recurring_line_terms AS term
         JOIN public.recurring_cohorts AS cohort
           ON cohort.tenant_id = term.tenant_id
          AND cohort.group_id = term.group_id
         LEFT JOIN public.recurring_execution_legs AS leg
           ON leg.tenant_id = term.tenant_id
          AND leg.cohort_id = cohort.id
          AND leg.is_current
         LEFT JOIN public.recurring_item_bindings AS item
           ON item.tenant_id = term.tenant_id
          AND item.leg_id = leg.id
          AND item.line_id = term.line_id
          AND item.is_current
        WHERE term.tenant_id = p_tenant_id
          AND term.group_id = own.group_id
          AND term.line_id = own.id
          AND term.by_kind = 'intake'
        ORDER BY term.version_num DESC,
                 cohort.created_at DESC,
                 cohort.id DESC,
                 leg.leg_index
        LIMIT 1
     ) AS amount
     WHERE gift.commitment_status IN ('active', 'past_due', 'stop_pending')
       AND gift.needs_proof IS FALSE
  ), pledges AS (
    SELECT DISTINCT ON (pledge.donor_id)
           pledge.id AS source_id,
           pledge.donor_id,
           FALSE AS unnamed_gift,
           pledge.currency,
           pledge.amount::numeric * CASE pg_catalog.lower(pledge.frequency)
             WHEN 'weekly' THEN 52
             WHEN 'biweekly' THEN 26
             WHEN 'monthly' THEN 12
             WHEN 'quarterly' THEN 4
             ELSE 1
           END AS annual_cents
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = p_tenant_id
       AND pledge.missionary_id = p_worker_id
       AND pledge.status = 'active'
       AND pg_catalog.lower(pledge.frequency) IN (
         'weekly', 'biweekly', 'monthly', 'quarterly', 'annually', 'annual', 'yearly'
       )
     ORDER BY pledge.donor_id,
              pledge.created_at DESC NULLS FIRST,
              pledge.id DESC
  )
  SELECT source.unnamed_gift,
         COALESCE(source.donor_id, source.source_id),
         CASE
           WHEN source.unnamed_gift IS FALSE
            AND private.donor_named_to_worker(donor, p_worker_id)
           THEN source.donor_id
         END,
         pg_catalog.lower(source.currency),
         source.annual_cents
    FROM (
      SELECT * FROM commitments
      UNION ALL
      SELECT * FROM pledges
    ) AS source
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = p_tenant_id
     AND donor.id = source.donor_id;
$$;

CREATE FUNCTION public.missionary_monthly_support(p_donor_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_answer jsonb;
BEGIN
  SELECT scope.out_tenant_id, scope.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS scope;

  WITH lines AS MATERIALIZED (
    SELECT * FROM private.worker_monthly_lines(v_tenant_id, v_worker_id)
  )
  SELECT pg_catalog.jsonb_build_object(
           'giver_count', (
             SELECT count(*)
               FROM (SELECT DISTINCT line.unnamed_gift, line.giver_id FROM lines AS line) AS giver
           ),
           'monthly', (
             SELECT COALESCE(
                      pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object('currency', total.currency, 'cents', total.cents)
                        ORDER BY total.currency COLLATE "C"
                      ),
                      '[]'::jsonb
                    )
               FROM (
                 SELECT line.currency,
                        pg_catalog.div(pg_catalog.sum(line.annual_cents) + 6, 12) AS cents
                   FROM lines AS line
                  GROUP BY line.currency
               ) AS total
           ),
           'named_donor_ids', (
             SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT line.named_donor_id), '[]'::jsonb)
               FROM lines AS line
              WHERE line.named_donor_id IS NOT NULL
                AND (p_donor_ids IS NULL OR line.named_donor_id = ANY (p_donor_ids))
           )
         )
    INTO v_answer;

  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION public.missionary_monthly_support(uuid[]) IS
  'The signed-in worker''s monthly givers, committed amount per currency, and the partners named to that worker who give monthly (AL-2671).';

ALTER FUNCTION private.worker_monthly_lines(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_monthly_lines(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION public.missionary_monthly_support(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_monthly_support(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_monthly_support(uuid[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
