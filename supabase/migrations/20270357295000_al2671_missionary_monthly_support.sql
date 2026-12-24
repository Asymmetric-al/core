-- AL-2671. Monthly partners and committed amount for a missionary.
--
-- Home and Partners counted recurring support from donor_pledges only. Since
-- monthly gifts are saved as recurring commitments, no new gift reached them.
-- One reader now counts both.
--
-- What it reads: each line of a commitment that is active, past_due or
-- stop_pending, whose giver needs no proof, and that goes to the worker or to
-- a fund of the worker, never the fee line, at the amount the provider charges
-- now, else the newest one signed up for; and each giver's newest recurring
-- pledge per status, by the rule of missionary_own_pledge_rows, at the full
-- precision of created_at.
--
-- Three standings, as phase 16 section H.3 of the ratified plan divides them:
--   current      gifts are being collected, late ones included;
--   paused       private.recurring_schedule_facts says paused or
--                resume_blocked, also while a stop is being confirmed, or an
--                older pledge has the status paused;
--   uncollected  the provider reports the subscription unpaid or paused.
-- Only current support is the worker's monthly support. The other two are
-- answered beside it. An account Core lost is not uncollected: the provider
-- can still charge the donor. Sign-up starts every gift the same day, so no
-- state for a future start is stored. The yearly factors are those of H.3.
--
-- Givers. A commitment the giver made without a name is a giver of its own,
-- beside what the same donor gives by name. One without a donor record counts
-- by itself. Counts and the current amounts depend on the gifts alone: naming
-- or not naming a partner to the worker does not change them. An amount beside
-- the current one is null when it holds any gift the worker may not name.
-- named_donor_ids holds only donors with current support that
-- private.donor_named_to_worker admits, and only for gifts made by name.
-- p_donor_ids narrows that list and nothing else.
--
-- The tenant and the worker come only from
-- private.require_caller_missionary_worker(). The amount is summed at its
-- yearly value and rounded once, to the nearest smallest unit. The reader is
-- planned for each call, so query compilation is off: it would run each time.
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
  standing text,
  unnamed_gift boolean,
  giver_id uuid,
  donor_id uuid,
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
    SELECT CASE
             WHEN gift.commitment_status IN ('active', 'past_due', 'stop_pending')
              AND EXISTS (
                    SELECT FROM public.recurring_pause_events AS pause
                     WHERE pause.tenant_id = p_tenant_id
                       AND pause.cohort_id = cohort.id)
              AND private.recurring_schedule_facts(p_tenant_id, cohort.id, (
                    SELECT private.recurring_next_date(epoch.giving_tz, epoch.anchor_day, epoch.final_date)
                      FROM public.recurring_schedule_epochs AS epoch
                     WHERE epoch.tenant_id = p_tenant_id
                       AND epoch.cohort_id = cohort.id
                     ORDER BY epoch.epoch_num DESC
                     LIMIT 1)) #>> '{pause,state}' IN ('paused', 'resume_blocked')
             THEN 'paused'
             WHEN leg.p_status IN ('unpaid', 'paused') THEN 'uncollected'
             ELSE 'current'
           END AS standing,
           gift.id AS source_id,
           gift.donor_id,
           gift.is_anonymous AS unnamed_gift,
           gift.currency,
           COALESCE(item.active_cents, term.amount_cents)::numeric * 12 AS annual_cents
      FROM own_lines AS own
      JOIN public.recurring_groups AS gift
        ON gift.tenant_id = p_tenant_id
       AND gift.id = own.group_id
     CROSS JOIN LATERAL (
       SELECT newest.id
         FROM public.recurring_cohorts AS newest
        WHERE newest.tenant_id = p_tenant_id
          AND newest.group_id = own.group_id
        ORDER BY newest.created_at DESC, newest.id DESC
        LIMIT 1
     ) AS cohort
     CROSS JOIN LATERAL (
       SELECT signed.amount_cents
         FROM public.recurring_line_terms AS signed
        WHERE signed.tenant_id = p_tenant_id
          AND signed.group_id = own.group_id
          AND signed.line_id = own.id
          AND signed.by_kind = 'intake'
        ORDER BY signed.version_num DESC
        LIMIT 1
     ) AS term
      LEFT JOIN LATERAL (
       SELECT running.id, running.p_status
         FROM public.recurring_execution_legs AS running
        WHERE running.tenant_id = p_tenant_id
          AND running.cohort_id = cohort.id
          AND running.is_current
        ORDER BY running.leg_index
        LIMIT 1
     ) AS leg ON TRUE
      LEFT JOIN public.recurring_item_bindings AS item
        ON item.tenant_id = p_tenant_id
       AND item.leg_id = leg.id
       AND item.line_id = own.id
       AND item.is_current
     WHERE gift.commitment_status IN ('active', 'past_due', 'stop_pending')
       AND gift.needs_proof IS FALSE
  ), pledges AS (
    SELECT DISTINCT ON (pledge.donor_id, pledge.status)
           CASE pledge.status WHEN 'paused' THEN 'paused' ELSE 'current' END AS standing,
           pledge.id AS source_id,
           pledge.donor_id,
           FALSE AS unnamed_gift,
           pledge.currency,
           pledge.amount::numeric * cadence.per_year AS annual_cents
      FROM public.donor_pledges AS pledge
      JOIN (VALUES
             ('weekly', 52), ('biweekly', 26), ('semimonthly', 24), ('monthly', 12), ('quarterly', 4),
             ('semiannual', 2), ('semiannually', 2), ('semi_annual', 2), ('semi_annually', 2),
             ('annually', 1), ('annual', 1), ('yearly', 1)
           ) AS cadence (name, per_year)
        ON cadence.name = pg_catalog.lower(pledge.frequency)
     WHERE pledge.tenant_id = p_tenant_id
       AND pledge.missionary_id = p_worker_id
       AND pledge.status IN ('active', 'paused')
     ORDER BY pledge.donor_id,
              pledge.status,
              pledge.created_at DESC NULLS FIRST,
              pledge.id DESC
  )
  SELECT source.standing,
         source.unnamed_gift,
         COALESCE(source.donor_id, source.source_id),
         source.donor_id,
         pg_catalog.lower(source.currency),
         source.annual_cents
    FROM (
      SELECT * FROM commitments
      UNION ALL
      SELECT * FROM pledges
    ) AS source;
$$;

CREATE FUNCTION public.missionary_monthly_support(p_donor_ids uuid[] DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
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
  ), named AS MATERIALIZED (
    SELECT donor.id, private.donor_named_to_worker(donor, v_worker_id) AS is_named
      FROM (
        SELECT DISTINCT line.donor_id
          FROM lines AS line
         WHERE NOT line.unnamed_gift
           AND (line.standing <> 'current' OR p_donor_ids IS NULL OR line.donor_id = ANY (p_donor_ids))
      ) AS giver
      JOIN public.donors AS donor
        ON donor.tenant_id = v_tenant_id
       AND donor.id = giver.donor_id
  ), givers AS (
    SELECT line.standing,
           count(DISTINCT (line.unnamed_gift, line.giver_id)) AS giver_count,
           pg_catalog.bool_and(NOT line.unnamed_gift AND named.is_named IS TRUE) AS all_named
      FROM lines AS line
      LEFT JOIN named ON named.id = line.donor_id
     GROUP BY line.standing
  ), totals AS (
    SELECT line.standing,
           line.currency,
           pg_catalog.div(pg_catalog.sum(line.annual_cents) + 6, 12) AS cents
      FROM lines AS line
     GROUP BY line.standing, line.currency
  ), amounts AS (
    SELECT total.standing,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('currency', total.currency, 'cents', total.cents)
             ORDER BY total.currency COLLATE "C"
           ) AS monthly
      FROM totals AS total
     GROUP BY total.standing
  )
  SELECT pg_catalog.jsonb_object_agg(kind.standing, pg_catalog.jsonb_build_object(
           'giver_count', COALESCE(giver.giver_count, 0),
           'monthly', CASE
             WHEN giver.standing IS NULL THEN '[]'::jsonb
             WHEN kind.standing = 'current' OR giver.all_named THEN amount.monthly
           END
         )) || pg_catalog.jsonb_build_object('named_donor_ids', (
           SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT line.donor_id), '[]'::jsonb)
             FROM lines AS line
             JOIN named ON named.id = line.donor_id AND named.is_named
            WHERE line.standing = 'current'
              AND NOT line.unnamed_gift
              AND (p_donor_ids IS NULL OR line.donor_id = ANY (p_donor_ids))
         ))
    INTO v_answer
    FROM pg_catalog.unnest(ARRAY['current', 'paused', 'uncollected']) AS kind (standing)
    LEFT JOIN givers AS giver ON giver.standing = kind.standing
    LEFT JOIN amounts AS amount ON amount.standing = kind.standing;

  RETURN v_answer;
END;
$$;

COMMENT ON FUNCTION public.missionary_monthly_support(uuid[]) IS
  'The signed-in worker''s monthly givers and amount per currency, current, paused and uncollected apart, and the partners named to that worker who give monthly now (AL-2671).';

ALTER FUNCTION private.worker_monthly_lines(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_monthly_lines(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

ALTER FUNCTION public.missionary_monthly_support(uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.missionary_monthly_support(uuid[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.missionary_monthly_support(uuid[]) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
