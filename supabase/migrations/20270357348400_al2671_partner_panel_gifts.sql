-- AL-2671: the partner panel lists the monthly gifts that Home and Partners
-- count, and no missionary reader answers a payment method.
--
--   * private.worker_recurring_lines(uuid, uuid), new: the lines of monthly
--     gifts that count for a worker. They go to the worker or to a fund of the
--     worker, are active and are not the fee line. The text is the first part of
--     private.worker_monthly_lines. It also says which of the two a line is.
--   * private.worker_monthly_lines(uuid, uuid), replaced: takes its lines from
--     that function. Its answer is the same.
--   * tenant_guard.missionary_recurring_support(uuid, uuid[], integer),
--     replaced: takes its lines from that function too, where it read only the
--     lines addressed to the worker. For a line whose partner is named:
--       - a gift that waits for its stop now carries its pause and resume date,
--         as Home counts it; it still has no next date and no skipped date;
--       - a new key, uncollected, is true for a gift Home counts as uncollected:
--         the provider has its subscription as unpaid or paused, and the partner
--         did not pause it. While the provider collects nothing there is no next
--         date and no skipped date. The running release ignores the new key.
--     A line whose partner may not be named keeps the answer it had: only gifts
--     addressed to the worker, no pause for a gift that waits for its stop, and
--     no new key. Who is named does not change.
--     The amount and the provider's status come from the newest cohort and its
--     lowest current leg, as in private.worker_monthly_lines.
--     The worker's lines are joined to their gifts first (MATERIALIZED), so the
--     naming rule runs for the worker's gifts only and never for every gift of
--     the organization.
--   * public.missionary_own_pledge_rows(uuid[], boolean, uuid, integer),
--     replaced: payment_method is null on every row. The column stays, because
--     the running release reads this shape; a later contract migration drops it.
--   * public.field_policies: payment_method of donations and donor_pledges is no
--     longer visible on the missionary surface (phase 16, H.6: the missionary
--     projection contains no card or bank type). No missionary read loads the
--     policy of either record type.
--
-- Signatures, owners, grants and search paths of the replaced functions stay.
-- Staff and donor readers are not touched.
--
-- Locks: metadata only on the three replaced functions, and two rows of
-- public.field_policies.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing, because the
-- readers are no longer the texts it expects. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.worker_recurring_lines(uuid,uuid)') IS NOT NULL
--    AND pg_catalog.strpos(p.prosrc, 'private.worker_recurring_lines(') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.missionary_recurring_support(uuid,uuid[],integer)');
-- Check ends
-- Version: 20270357348400.
--
-- Grants: docs/security/function-execute-grants/al-2671-partner-panel-gifts.md.
-- Down: rollback_20270357348400_al2671_partner_panel_gifts.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN
    SELECT *
      FROM (VALUES
        ('tenant_guard.missionary_recurring_support(uuid,uuid[],integer)', 'e1bc3392de447a6f93607d9ad35378ee'),
        ('private.worker_monthly_lines(uuid,uuid)', 'c9324b6c4396436a12ebba5f38f6a25a'),
        ('public.missionary_own_pledge_rows(uuid[],boolean,uuid,integer)', 'db8865451e070d7f8cdb93da4e196279')
      ) AS e(signature, digest)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.digest THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE FUNCTION private.worker_recurring_lines(p_tenant_id uuid, p_worker_id uuid)
RETURNS TABLE (id uuid, group_id uuid, to_worker boolean)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
AS $function$
  SELECT line.id, line.group_id, TRUE
    FROM public.recurring_lines AS line
   WHERE line.tenant_id = p_tenant_id
     AND line.missionary_id = p_worker_id
     AND line.status = 'active'
     AND NOT line.is_fee_cover
  UNION ALL
  SELECT line.id, line.group_id, FALSE
    FROM public.funds AS fund
    JOIN public.recurring_lines AS line
      ON line.tenant_id = fund.tenant_id
     AND line.fund_id = fund.id
   WHERE fund.tenant_id = p_tenant_id
     AND fund.missionary_id = p_worker_id
     AND line.status = 'active'
     AND NOT line.is_fee_cover;
$function$;

ALTER FUNCTION private.worker_recurring_lines(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.worker_recurring_lines(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.worker_recurring_lines(uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.worker_monthly_lines(p_tenant_id uuid, p_worker_id uuid)
 RETURNS TABLE(standing text, unnamed_gift boolean, giver_id uuid, donor_id uuid, currency text, annual_cents numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH own_lines AS MATERIALIZED (
    SELECT line.id, line.group_id
      FROM private.worker_recurring_lines(p_tenant_id, p_worker_id) AS line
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
$function$;

CREATE OR REPLACE FUNCTION public.missionary_own_pledge_rows(p_donor_ids uuid[] DEFAULT NULL::uuid[], p_active_only boolean DEFAULT false, p_after_id uuid DEFAULT NULL::uuid, p_limit integer DEFAULT 1000)
 RETURNS TABLE(id uuid, donor_id uuid, missionary_id uuid, amount bigint, currency text, frequency text, status text, start_date date, created_at timestamp with time zone, end_date date, next_payment_date date, total_paid bigint, total_expected bigint, payments_completed integer, payments_remaining integer, payment_method text, is_current_commitment boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id uuid;
  v_worker_id uuid;
  v_donor_ids uuid[];
BEGIN
  SELECT s.out_tenant_id, s.out_worker_id
    INTO v_tenant_id, v_worker_id
    FROM private.require_caller_missionary_worker() AS s;

  IF p_donor_ids IS NOT NULL THEN
    SELECT COALESCE(pg_catalog.array_agg(donor.id), '{}'::uuid[])
      INTO v_donor_ids
      FROM public.donors AS donor
     WHERE donor.tenant_id = v_tenant_id
       AND donor.id = ANY (p_donor_ids)
       AND private.donor_named_to_worker(donor, v_worker_id);
  END IF;

  RETURN QUERY
  WITH page AS MATERIALIZED (
    SELECT pledge.*
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = v_tenant_id
       AND pledge.missionary_id = v_worker_id
       AND (p_donor_ids IS NULL OR pledge.donor_id = ANY (v_donor_ids))
       AND (p_active_only IS NOT TRUE OR pledge.status = 'active')
       AND (p_after_id IS NULL OR pledge.id > p_after_id)
     ORDER BY pledge.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 1000), 1), 1000)
  ),
  commitments AS MATERIALIZED (
    SELECT DISTINCT ON (pledge.donor_id) pledge.id
      FROM public.donor_pledges AS pledge
     WHERE pledge.tenant_id = v_tenant_id
       AND pledge.missionary_id = v_worker_id
       AND pledge.status = 'active'
       AND pg_catalog.lower(pledge.frequency) IN (
         'weekly', 'biweekly', 'monthly', 'quarterly', 'annually', 'annual', 'yearly'
       )
     ORDER BY pledge.donor_id,
              pg_catalog.date_trunc('milliseconds', pledge.created_at) DESC NULLS FIRST,
              pledge.id DESC
  )
  SELECT page.id,
         CASE
           WHEN private.donor_named_to_worker(donor, v_worker_id) THEN page.donor_id
         END,
         page.missionary_id,
         page.amount,
         page.currency,
         page.frequency,
         page.status,
         page.start_date,
         page.created_at,
         page.end_date,
         page.next_payment_date,
         page.total_paid,
         page.total_expected,
         page.payments_completed,
         page.payments_remaining,
         NULL::text,
         page.id IN (SELECT commitment.id FROM commitments AS commitment)
    FROM page
    LEFT JOIN public.donors AS donor
      ON donor.tenant_id = v_tenant_id
     AND donor.id = page.donor_id
   ORDER BY page.id;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
  v_limit integer;
  v_rows jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'active missionary assignment required' USING ERRCODE = '42501';
  END IF;

  v_worker := tenant_guard.own_ministry(v_ctx);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);

  WITH "lines" AS MATERIALIZED (
    SELECT g.tenant_id,
           g.id AS group_id,
           g.donor_id,
           g.is_anonymous,
           g.created_at,
           g.commitment_status,
           g.currency,
           own.id AS line_id,
           own.to_worker
      FROM private.worker_recurring_lines(v_ctx.tenant_id, v_worker) AS own
      JOIN public.recurring_groups AS g ON g.tenant_id = v_ctx.tenant_id AND g.id = own.group_id
     WHERE g.needs_proof IS FALSE
  ), "support" AS (
    SELECT l.group_id,
           l.created_at,
           l.commitment_status,
           l.currency,
           l.line_id,
           l.to_worker,
           CASE
             WHEN l.is_anonymous IS FALSE
              AND private.donor_named_to_worker_by_id(l.tenant_id, l.donor_id, v_worker)
             THEN l.donor_id
           END AS donor_id,
           charge.amount_cents,
           charge.stopped
      FROM "lines" AS l, LATERAL (
       SELECT COALESCE(b.active_cents, t.amount_cents) AS amount_cents,
              COALESCE(x.p_status IN ('unpaid', 'paused'), FALSE) AS stopped
         FROM public.recurring_line_terms AS t
         JOIN public.recurring_cohorts AS c ON c.tenant_id = t.tenant_id AND c.group_id = t.group_id
         LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
         LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
        WHERE t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.line_id AND t.by_kind = 'intake'
        ORDER BY t.version_num DESC, c.created_at DESC, c.id DESC, x.leg_index
        LIMIT 1
     ) AS charge
  ), "shown" AS (
    SELECT s.*
      FROM "support" AS s
     WHERE CASE WHEN p_donor_ids IS NULL THEN s.to_worker OR s.donor_id IS NOT NULL
                ELSE s.donor_id = ANY (p_donor_ids) END
     ORDER BY s.created_at DESC, s.line_id
     LIMIT v_limit
  ), "skips" AS (
    SELECT DISTINCT ON (s.group_id) s.group_id,
           s.commitment_status <> 'stop_pending' AND (s.donor_id IS NULL OR NOT s.stopped) AS coming,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN s.commitment_status IN ('active', 'past_due')
                    OR (s.commitment_status = 'stop_pending' AND s.donor_id IS NOT NULL)
                  THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END) AS facts
      FROM "shown" AS s
      JOIN public.recurring_cohorts AS c ON c.tenant_id = v_ctx.tenant_id AND c.group_id = s.group_id
      JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
     ORDER BY s.group_id, c.created_at DESC, c.id DESC, e.epoch_num DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'donor_id', s.donor_id,
           'amount_cents', s.amount_cents,
           'currency', s.currency,
           'status', s.commitment_status,
           'next_date', CASE WHEN sk.coming THEN sk.facts -> 'next_date' END,
           -- A donor's request is shown once it holds, never while it is open.
           'skipped_next', CASE WHEN sk.coming AND sk.facts #>> '{skip,state}' = 'confirmed' THEN sk.facts #> '{skip,date}' END,
           'pause', CASE WHEN sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')
                         THEN pg_catalog.jsonb_build_object('resumes_on', sk.facts #> '{pause,resumes_on}',
                           'indefinite', sk.facts #>> '{pause,starts_on}' IS NOT NULL AND sk.facts #>> '{pause,resumes_on}' IS NULL) END,
           'skipped_dates', COALESCE(sk.facts -> 'skipped_dates', '[]'::jsonb),
           'invoice_status', (
             SELECT i.invoice_status
               FROM public.recurring_invoices AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.group_id = s.group_id
              ORDER BY i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
                       i.created_at DESC, i.id DESC
              LIMIT 1)
         ) || CASE WHEN s.donor_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
           'uncollected', s.stopped
             AND s.commitment_status IN ('active', 'past_due', 'stop_pending')
             AND (sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')) IS NOT TRUE)
         END ORDER BY s.created_at DESC, s.line_id), '[]'::jsonb)
    INTO v_rows
    FROM "shown" AS s
    LEFT JOIN "skips" AS sk ON sk.group_id = s.group_id;

  RETURN v_rows;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

UPDATE public.field_policies
   SET visible = FALSE
 WHERE tenant_id IS NULL
   AND surface = 'missionary'
   AND field_key = 'payment_method'
   AND record_type IN ('donations', 'donor_pledges');

COMMIT;
