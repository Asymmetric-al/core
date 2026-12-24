-- AL-2671: a monthly gift that the payment provider does not collect is not
-- shown as active with a next date.
--
--   * private.recurring_provider_paused(uuid, uuid), new: true while the
--     provider reports the subscription as paused, or holds its collection and
--     Core did not ask for that.
--   * private.recurring_schedule_facts(uuid, uuid, date), replaced: a paused
--     subscription reads "changed" and has no next date, also while the donor's
--     own pause holds, because Core cannot resume such a subscription. A hold
--     that Core asked for is still the donor's own pause, with its planned
--     date. "changed" carries the new key provider_paused. A pause or resume
--     that the provider did not confirm has no next date. A skip is still shown.
--   * public.staff_gift_commitment(uuid), replaced: an active gift reads paused
--     while it is paused at the provider and until its resume is confirmed, and
--     unconfirmed while that is not known.
--   * tenant_guard.missionary_recurring_support(uuid, uuid[], integer),
--     replaced: no next date until a resume is confirmed, and a gift the
--     provider paused is uncollected. What a donor asked for is still not told
--     before it holds. A line whose partner may not be named gets no new key.
--   * private.worker_monthly_lines(uuid, uuid), replaced: counts a gift the
--     provider paused as uncollected, as the panel shows it.
--
-- The donor and staff lists take the change from the schedule facts. Both
-- releases of the application read the answers: the running release ignores the
-- new key, and the new release treats a missing key as unconfirmed.
-- Signatures, owners, grants and search paths of the replaced functions stay.
-- No row is written.
--
-- Locks: metadata only on the replaced functions.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing, because the
-- functions are no longer the texts it expects. The check is true only once this
-- file has committed. Then follow docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.recurring_provider_paused(uuid,uuid)') IS NOT NULL
--    AND pg_catalog.strpos(p.prosrc, 'provider_paused') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.missionary_recurring_support(uuid,uuid[],integer)');
-- Check ends
-- Version: 20270357361000.
--
-- Grants: docs/security/function-execute-grants/al-2671-paused-monthly-gifts.md.
-- Down: rollback_20270357361000_al2671_paused_monthly_gifts.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN
    SELECT *
      FROM (VALUES
        ('private.recurring_schedule_facts(uuid,uuid,date)', 'a90a04a84bcc8e34f921f9a365ae6b8d'),
        ('public.staff_gift_commitment(uuid)', '28f452853b0c5a2baab6f925abcc8f8f'),
        ('private.worker_monthly_lines(uuid,uuid)', 'd080794f81b40cc6107c34685505d48d'),
        ('tenant_guard.missionary_recurring_support(uuid,uuid[],integer)', '015c9ba65d32b917946665c731e9a6e3')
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

CREATE FUNCTION private.recurring_provider_paused(p_tenant uuid, p_cohort uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.recurring_execution_legs AS l
     WHERE l.tenant_id = p_tenant AND l.cohort_id = p_cohort AND l.is_current
       AND (l.p_status = 'paused'
         OR (l.pause_behavior IS NOT NULL
           AND (l.pause_resumes_at IS NULL OR l.pause_resumes_at > pg_catalog.now())
           AND private.recurring_hold_changed(p_tenant, p_cohort))));
$$;

ALTER FUNCTION private.recurring_provider_paused(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.recurring_provider_paused(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_provider_paused(uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.recurring_schedule_facts(p_tenant uuid, p_cohort uuid, p_next date)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  o public.recurring_provider_ops;
  r public.recurring_pause_events;
  v_today date;
  v_tz text;
  v_invoice text;
  v_state text;
  v_next date := p_next;
  v_blocked constant text[] := ARRAY['account_disconnected', 'card_missing', 'card_expired', 'collection_changed', 'subscription_inactive'];
  v_auto boolean;
  v_cut_off boolean;
BEGIN
  IF p_next IS NOT NULL THEN
    SELECT (pg_catalog.now() AT TIME ZONE e.giving_tz)::date, e.giving_tz INTO STRICT v_today, v_tz
      FROM public.recurring_schedule_epochs AS e
     WHERE e.tenant_id = p_tenant AND e.cohort_id = p_cohort ORDER BY e.epoch_num DESC LIMIT 1;
    SELECT * INTO o FROM public.recurring_provider_ops AS x
     WHERE x.tenant_id = p_tenant AND x.cohort_id = p_cohort AND x.status <> 'abandoned'
       AND x.request_kind IN ('pause_collection', 'resume_collection')
     ORDER BY x.cohort_seq DESC LIMIT 1;
    r := private.recurring_open_pause(p_tenant, p_cohort, v_today);
    v_auto := o.req_params ? 'pause_op';
    -- The pause is over, but Core lost the account before it could end it.
    v_cut_off := o.request_kind = 'pause_collection' AND o.status = 'linked' AND r.id IS NULL AND EXISTS (
      SELECT FROM public.recurring_cohorts AS c
        JOIN public.payment_account_bindings AS b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
       WHERE c.tenant_id = p_tenant AND c.id = p_cohort AND (b.status = 'disconnected' OR c.ctrl_state <> 'managed'));
    -- A parked change that was never sent did not happen. The first gift date
    -- after it says what happened instead.
    IF o.status = 'parked' AND NOT o.unknown_out THEN
      SELECT i.invoice_status INTO v_invoice
        FROM public.recurring_invoices AS i
       WHERE i.tenant_id = p_tenant AND i.group_id = o.group_id AND i.reason = 'subscription_cycle'
         AND i.invoice_status NOT IN ('draft', 'open')
         AND (i.period_start AT TIME ZONE v_tz)::date >= COALESCE((o.req_params ->> 'first_date')::date,
               (o.req_params #>> '{change,ends_on}')::date)
       ORDER BY i.period_start, i.created_at, i.id
       LIMIT 1;
    END IF;
    v_state := CASE
      WHEN private.recurring_hold_changed(p_tenant, p_cohort) OR EXISTS (
        SELECT FROM public.recurring_execution_legs AS l
         WHERE l.tenant_id = p_tenant AND l.cohort_id = p_cohort AND l.is_current AND l.p_status = 'paused') THEN 'changed'
      WHEN v_invoice IS NOT NULL THEN CASE
        WHEN o.request_kind = 'resume_collection' THEN CASE WHEN v_invoice = 'void' THEN 'resume_blocked' END
        WHEN v_invoice <> 'void' AND (o.req_params ->> 'first_date')::date >= v_today - 14 THEN 'failed' END
      WHEN o.unknown_out OR o.status = 'parked' THEN
        CASE o.request_kind WHEN 'pause_collection' THEN 'uncertain' ELSE 'resume_uncertain' END
      WHEN o.request_kind = 'pause_collection' THEN CASE
        WHEN o.status IN ('queued', 'sending', 'retry_wait') THEN 'requested'
        WHEN r.id IS NOT NULL THEN 'paused'
        WHEN v_cut_off THEN 'resume_blocked'
        WHEN o.status = 'linked' THEN 'resume_requested'
        WHEN o.updated_at > pg_catalog.now() - INTERVAL '14 days' THEN 'failed' END
      WHEN o.status = 'linked' OR o.id IS NULL OR r.created_at > o.updated_at THEN CASE WHEN r.id IS NOT NULL THEN 'paused' END
      WHEN o.status IN ('refused', 'dead_letter') OR (v_auto AND o.last_error = ANY (v_blocked)) THEN 'resume_blocked'
      WHEN r.id IS NOT NULL THEN 'paused'
      ELSE 'resume_requested' END;
    IF v_state = 'changed' OR (v_state IN ('paused', 'resume_blocked') AND r.resumes_on IS NULL) THEN
      v_next := NULL;
    ELSIF v_state IS NOT NULL AND v_state NOT IN ('requested', 'uncertain', 'failed') THEN
      SELECT pg_catalog.min(d.gift) INTO v_next
        FROM private.recurring_gift_dates(p_tenant, p_cohort, GREATEST(v_today + 1, r.resumes_on),
          GREATEST(v_today + 1, r.resumes_on) + 62) AS d(gift)
       WHERE NOT private.recurring_date_paused(p_tenant, p_cohort, d.gift);
    END IF;
  END IF;

  RETURN private.recurring_skip_facts(p_tenant, p_cohort, v_next)
    || CASE WHEN v_state IN ('uncertain', 'resume_uncertain')
            THEN '{"next_date": null, "following_date": null}'::jsonb ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'pause', CASE WHEN v_state IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'state', v_state,
      'starts_on', r.starts_on,
      'resumes_on', r.resumes_on,
      'first_date', CASE WHEN v_state IN ('requested', 'uncertain', 'failed') THEN o.req_params -> 'first_date' END,
      'reason', CASE WHEN v_state = 'failed' OR v_state = 'resume_blocked' THEN
        CASE WHEN v_cut_off THEN 'account_disconnected'
             WHEN v_invoice IS NULL THEN o.last_error
             WHEN o.request_kind = 'pause_collection' THEN 'pause_date_passed' ELSE 'account_disconnected' END END)
      || CASE WHEN v_state = 'changed' THEN pg_catalog.jsonb_build_object(
           'provider_paused', private.recurring_provider_paused(p_tenant, p_cohort)) ELSE '{}'::jsonb END END,
    'can_change', p_next IS NOT NULL AND v_state IS DISTINCT FROM 'changed'
      AND NOT private.recurring_pause_busy(p_tenant, p_cohort));
END;
$$;

CREATE OR REPLACE FUNCTION public.staff_gift_commitment(p_donation_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_tenant uuid := authz.current_tenant_id();
  v_sees_anonymous boolean;
  v_commitment jsonb;
  g record;
BEGIN
  IF v_tenant IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.' USING ERRCODE = '42501';
  END IF;

  SELECT r.id, r.commitment_status, r.currency,
         r.is_anonymous OR private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous) AS is_anonymous,
         ARRAY(SELECT DISTINCT x.id
                 FROM pg_catalog.unnest(ARRAY[r.donor_id, d.donor_id]) AS x(id)
                WHERE x.id IS NOT NULL) AS donors
    INTO g
    FROM public.donations AS d
    JOIN public.recurring_invoices AS i ON i.tenant_id = d.tenant_id AND i.donation_id = d.id
    JOIN public.recurring_groups AS r ON r.tenant_id = i.tenant_id AND r.id = i.group_id
   WHERE d.tenant_id = v_tenant
     AND d.id = p_donation_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('linked', false, 'commitment', NULL);
  END IF;

  v_sees_anonymous :=
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), false)
    OR COALESCE(authz.assignment_is_tenant_admin(), false);

  IF (g.is_anonymous AND NOT v_sees_anonymous)
     OR EXISTS (
       SELECT FROM pg_catalog.unnest(g.donors) AS x(id)
        WHERE private.donor_is_restricted_by_id(v_tenant, x.id) IS NOT FALSE
           OR (NOT v_sees_anonymous AND private.donor_chose_anonymity_by_id(v_tenant, x.id) IS NOT FALSE)) THEN
    RETURN pg_catalog.jsonb_build_object('linked', true, 'commitment', NULL);
  END IF;

  WITH "cohort" AS (
    SELECT c.id
      FROM public.recurring_cohorts AS c
     WHERE c.tenant_id = v_tenant AND c.group_id = g.id
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 1
  ), "epoch" AS (
    SELECT private.recurring_schedule_facts(v_tenant, c.id,
             CASE WHEN g.commitment_status IN ('active', 'past_due')
                  THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END) AS facts
      FROM public.recurring_schedule_epochs AS e
      JOIN "cohort" AS c ON c.id = e.cohort_id
     WHERE e.tenant_id = v_tenant
     ORDER BY e.epoch_num DESC
     LIMIT 1
  ), "terms" AS (
    SELECT DISTINCT ON (t.line_id) t.line_id, COALESCE(b.active_cents, t.amount_cents) AS amount_cents
      FROM public.recurring_line_terms AS t
      CROSS JOIN "cohort" AS c
      LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
     WHERE t.tenant_id = v_tenant AND t.group_id = g.id AND t.by_kind = 'intake'
     ORDER BY t.line_id, t.version_num DESC
  ), "lines" AS (
    SELECT pg_catalog.sum(t.amount_cents)::bigint AS total,
           pg_catalog.jsonb_agg(COALESCE(f.name,
             CASE WHEN wp.security_level IN ('standard', 'sensitive') THEN wp.display_name
                  ELSE wp.public_alias END, 'Monthly gift') ORDER BY l.line_num)
             FILTER (WHERE NOT l.is_fee_cover) AS labels
      FROM public.recurring_lines AS l
      JOIN "terms" AS t ON t.line_id = l.id
      LEFT JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
      LEFT JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.id = l.missionary_id
      LEFT JOIN public.parties AS wp ON wp.tenant_id = w.tenant_id AND wp.id = w.party_id
     WHERE l.tenant_id = v_tenant AND l.group_id = g.id AND l.status = 'active'
  ), "gifts" AS (
    SELECT pg_catalog.count(*) AS total,
           pg_catalog.max(d.gift_date) FILTER (WHERE NOT EXISTS (
             SELECT FROM public.staged_gifts AS s
              WHERE s.tenant_id = d.tenant_id AND s.donation_id = d.id
                AND s.gift_date IS NULL AND s.status <> 'posted'
                AND NOT EXISTS (SELECT FROM public.posted_gifts AS p
                                 WHERE p.tenant_id = d.tenant_id AND p.donation_id = d.id))) AS last_date
      FROM public.recurring_invoices AS i
      JOIN public.donations AS d ON d.tenant_id = i.tenant_id AND d.id = i.donation_id
     WHERE i.tenant_id = v_tenant AND i.group_id = g.id
       AND (v_sees_anonymous OR NOT private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous))
  )
  SELECT pg_catalog.jsonb_build_object(
           'group_id', g.id,
           'status', CASE WHEN g.commitment_status <> 'active' THEN g.commitment_status
                          WHEN e.facts #>> '{pause,state}' IN ('paused', 'resume_blocked', 'resume_requested')
                            OR e.facts #>> '{pause,provider_paused}' = 'true' THEN 'paused'
                          WHEN e.facts #>> '{pause,state}' IN ('uncertain', 'resume_uncertain', 'changed') THEN 'unconfirmed'
                          ELSE 'active' END,
           'cadence', 'monthly',
           'amount_cents', ln.total,
           'currency', g.currency,
           'labels', COALESCE(ln.labels, '[]'::jsonb),
           'next_date', e.facts -> 'next_date',
           'gift_count', n.total,
           'last_gift_date', n.last_date)
    INTO v_commitment
    FROM "lines" AS ln
   CROSS JOIN "gifts" AS n
    LEFT JOIN "epoch" AS e ON true
   WHERE ln.total IS NOT NULL;

  RETURN pg_catalog.jsonb_build_object('linked', true, 'commitment', v_commitment);
END;
$function$;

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
             WHEN leg.p_status IN ('unpaid', 'paused')
               OR (leg.pause_behavior IS NOT NULL
                 AND private.recurring_provider_paused(p_tenant_id, cohort.id))
             THEN 'uncollected'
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
       SELECT running.id, running.p_status, running.pause_behavior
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
           'next_date', CASE WHEN sk.coming AND sk.facts #>> '{pause,state}' IS DISTINCT FROM 'resume_requested'
                             THEN sk.facts -> 'next_date' END,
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
           'uncollected', (s.stopped OR sk.facts #>> '{pause,provider_paused}' = 'true') IS TRUE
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

NOTIFY pgrst, 'reload schema';

COMMIT;
