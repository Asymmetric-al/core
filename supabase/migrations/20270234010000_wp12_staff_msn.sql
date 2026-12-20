-- AL-2685 / AL-2671. Monthly giving for staff and missionaries.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace tenant_guard functions. issue=AL-2685
--
-- 1. tenant_guard.staff_recurring_commitments reads the organization's
--    commitments for staff holding contributions.view_detail: email-matched
--    (needs_proof) ones included, each with its current line amounts, its
--    latest billing-period status, earlier failures and open invoice cases.
--    A plain status or NULL reads the newest page. Append @<last group UUID>
--    to a status (or use @<last group UUID> alone) for the next older page.
--    Only verified, unmasked donor names and ids can appear or be filtered.
-- 2. tenant_guard.cancel_recurring_staff lets staff holding
--    contributions.apply_corrections stop a commitment with a reason of 3 to
--    500 characters, email-matched ones included. It records the stop at
--    once (stop_pending), cancels Core's scheduled occurrences and queues
--    one cancel_subscription operation keyed rec:<group>:cancel with the
--    provider request {subscription, invoice_now:false, prorate:false}. A
--    repeat returns the same operation. A stale revision fails 40001; a
--    commitment Core no longer controls, or one with no subscription yet,
--    fails 55000; another organization's commitment fails P0002.
-- 3. tenant_guard.missionary_recurring_support reads the monthly support
--    lines given to the caller's own worker record. It still opens with
--    partners.add and now also requires a live missionary assignment and
--    one worker record, as public.missionary_own_donor_activities does.
--    A donor is named only when the gift
--    is not anonymous and the donor is neither restricted nor anonymous to
--    recipients by default; otherwise donor_id is null. Asked for donors by
--    id, it returns only lines that name them. Email-matched commitments
--    stay hidden.
-- 4. New private.recurring_next_date(text, integer, date): the next gift
--    date after today in the giving time zone, clamped to the month's end.
--
-- Signatures, return types, defaults, owners, marks and grants of the three
-- commands stay as 20270230010000 set them; only their bodies change.
-- Expand only: one new function, three replaced bodies, two indexes.
--
-- Locks: the indexes take SHARE on the two new monthly tables before
-- intake ships. Wait at most five seconds.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('private.recurring_next_date(text,integer,date)') IS NOT NULL
--   AND has_function_privilege('tenant_guard', 'private.recurring_next_date(text,integer,date)', 'EXECUTE')
--   AND NOT has_function_privilege('authenticated', 'private.recurring_next_date(text,integer,date)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: roll back the application first, so no Mission Control or
-- missionary screen calls the three commands, then run
-- rollback_20270234010000_wp12_staff_msn.sql as the migrating postgres
-- role. It restores the three refusing bodies of 20270230010000 and drops
-- the helper and page indexes. A stop already recorded stays recorded.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE INDEX recurring_groups_staff_page ON public.recurring_groups (tenant_id, created_at DESC, id);
CREATE INDEX recurring_invoices_staff_period ON public.recurring_invoices
  (tenant_id, group_id, period_start DESC NULLS LAST, period_end DESC NULLS LAST, created_at DESC, id DESC);

CREATE FUNCTION private.recurring_next_date(p_tz text, p_anchor_day integer, p_final date)
RETURNS date LANGUAGE sql STABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH today AS (
    SELECT (pg_catalog.now() AT TIME ZONE p_tz)::date AS d
  ), months AS (
    SELECT t.d, (pg_catalog.date_trunc('month', t.d) + m.step * INTERVAL '1 month')::date AS first_day
      FROM today AS t
     CROSS JOIN (VALUES (0), (1)) AS m(step)
  ), gifts AS (
    SELECT m.d,
           m.first_day + (LEAST(p_anchor_day,
             EXTRACT(DAY FROM (m.first_day + INTERVAL '1 month' - INTERVAL '1 day'))::integer) - 1) AS gift
      FROM months AS m
  )
  SELECT g.gift
    FROM gifts AS g
   WHERE g.gift > g.d
     AND (p_final IS NULL OR g.gift <= p_final)
   ORDER BY g.gift
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.recurring_next_date(text, integer, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.recurring_next_date(text, integer, date) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_limit integer;
  v_rows jsonb;
  v_after uuid;
  v_after_at timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');

  IF p_status COLLATE "C" ~ '^[a-z_]*@[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    v_after := pg_catalog.split_part(p_status, '@', 2)::uuid;
    p_status := NULLIF(pg_catalog.split_part(p_status, '@', 1), '');
    SELECT g.created_at INTO v_after_at
      FROM public.recurring_groups AS g
     WHERE g.tenant_id = v_ctx.tenant_id AND g.id = v_after;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'recurring_group_not_found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF p_status IS NOT NULL
     AND p_status NOT IN ('pending', 'active', 'past_due', 'stop_pending', 'cancelled', 'not_started') THEN
    RAISE EXCEPTION 'recurring_status_invalid' USING ERRCODE = '22023';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);

  WITH "visible" AS (
    SELECT g.id, g.commitment_status, g.commitment_revision, g.currency, g.needs_proof, g.cover_fees, g.created_at,
           CASE WHEN g.donor_id IS NOT NULL AND NOT g.is_anonymous AND NOT g.needs_proof
                 AND private.donor_is_restricted_by_id(g.tenant_id, g.donor_id) IS FALSE
                 AND private.donor_is_anonymous_to_recipient_by_id(g.tenant_id, g.donor_id) IS FALSE
                THEN g.donor_id END AS donor_id
      FROM public.recurring_groups AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND (p_status IS NULL OR g.commitment_status = p_status)
       AND (p_donor IS NULL OR g.donor_id = p_donor)
       AND (v_after IS NULL OR g.created_at < v_after_at OR (g.created_at = v_after_at AND g.id > v_after))
  ), "picked" AS (
    SELECT v.*
      FROM "visible" AS v
     WHERE p_donor IS NULL OR v.donor_id = p_donor
     ORDER BY v.created_at DESC, v.id
     LIMIT v_limit
  ), "cohort" AS (
    SELECT DISTINCT ON (c.group_id) c.group_id, c.id,
           CASE WHEN b.status='disconnected' OR c.livemode THEN 'control_lost' ELSE c.ctrl_state END AS ctrl_state
      FROM public.recurring_cohorts AS c
      JOIN "picked" AS p ON p.id = c.group_id
      JOIN public.payment_account_bindings AS b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
     WHERE c.tenant_id = v_ctx.tenant_id
     ORDER BY c.group_id, c.created_at DESC, c.id DESC
  ), "epoch" AS (
    SELECT DISTINCT ON (e.cohort_id) e.cohort_id, e.giving_tz, e.anchor_date, e.anchor_day, e.final_date
      FROM public.recurring_schedule_epochs AS e
      JOIN "cohort" AS c ON c.id = e.cohort_id
     WHERE e.tenant_id = v_ctx.tenant_id
     ORDER BY e.cohort_id, e.epoch_num DESC
  ), "terms" AS (
    SELECT DISTINCT ON (t.line_id) t.line_id, COALESCE(b.active_cents, t.amount_cents) AS amount_cents
      FROM public.recurring_line_terms AS t
      JOIN "cohort" AS c ON c.group_id = t.group_id
      LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
     WHERE t.tenant_id = v_ctx.tenant_id AND t.by_kind = 'intake'
     ORDER BY t.line_id, t.version_num DESC
  ), "lines" AS (
    SELECT l.group_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'line_id', l.id,
             'label', COALESCE(f.name,
               CASE WHEN wp.security_level IN ('standard', 'sensitive') THEN wp.display_name
                    ELSE wp.public_alias END, 'Monthly gift'),
             'amount_cents', t.amount_cents,
             'is_fee_cover', l.is_fee_cover
           ) ORDER BY l.line_num) AS items,
           pg_catalog.sum(t.amount_cents)::bigint AS total
      FROM public.recurring_lines AS l
      JOIN "picked" AS p ON p.id = l.group_id
      JOIN "terms" AS t ON t.line_id = l.id
      LEFT JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
      LEFT JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.id = l.missionary_id
      LEFT JOIN public.parties AS wp ON wp.tenant_id = w.tenant_id AND wp.id = w.party_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.status = 'active'
     GROUP BY l.group_id
  ), "invoice" AS (
    SELECT DISTINCT ON (i.group_id) i.group_id, i.invoice_status,
           pg_catalog.bool_or(i.invoice_status = 'payment_failed') OVER (PARTITION BY i.group_id) AS has_failed_invoice
      FROM public.recurring_invoices AS i
      JOIN "picked" AS p ON p.id = i.group_id
     WHERE i.tenant_id = v_ctx.tenant_id
     ORDER BY i.group_id, i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
              i.created_at DESC, i.id DESC
  ), "open_cases" AS (
    SELECT i.group_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'case_id', k.id,
             'kind', k.kind,
             'expected_cents', k.expected_cents,
             'paid_cents', k.paid_cents,
             'fee_cover', CASE WHEN p.cover_fees THEN
               COALESCE((e.processing_outcome -> 'fee_cover') - 'fund_id', '"unverified"'::jsonb) END,
             'currency', k.currency
           ) ORDER BY k.created_at, k.id) AS items
      FROM public.recurring_invoice_cases AS k
      JOIN public.recurring_invoices AS i ON i.tenant_id = k.tenant_id AND i.id = k.inv_row_id
      JOIN "picked" AS p ON p.id = i.group_id
      LEFT JOIN public.stripe_connect_events AS e ON e.tenant_id = k.tenant_id AND e.id = k.event_id
     WHERE k.tenant_id = v_ctx.tenant_id
       AND k.resolved_at IS NULL
     GROUP BY i.group_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'group_id', p.id,
           'status', p.commitment_status,
           'revision', p.commitment_revision,
           'ctrl_state', c.ctrl_state,
           'has_subscription', EXISTS (
             SELECT 1 FROM public.recurring_execution_legs AS leg
              WHERE leg.tenant_id = v_ctx.tenant_id AND leg.cohort_id = c.id
                AND leg.is_current AND leg.sub_id IS NOT NULL),
           'stop_failed', p.commitment_status = 'stop_pending' AND EXISTS (
             SELECT FROM public.recurring_provider_ops AS o
              WHERE o.tenant_id = v_ctx.tenant_id AND o.cohort_id = c.id AND o.request_kind = 'cancel_subscription'
                AND o.status IN ('dead_letter','refused','abandoned','parked')
                AND NOT (o.status='parked' AND o.park_reason IS NOT DISTINCT FROM 'binding_disconnected'
                         AND c.ctrl_state<>'managed')),
           'amount_change', (SELECT CASE
             WHEN o.unknown_out OR o.status = 'parked' THEN 'uncertain'
             WHEN o.status IN ('dead_letter','refused','abandoned') THEN 'failed'
             WHEN o.status <> 'linked' THEN 'pending' END
             FROM public.recurring_provider_ops AS o
            WHERE o.tenant_id = v_ctx.tenant_id AND o.cohort_id = c.id AND o.request_kind = 'update_item_amount'
            ORDER BY o.cohort_seq DESC LIMIT 1),
           'amount_cents', ln.total,
           'currency', p.currency,
           'lines', ln.items,
           'giving_tz', e.giving_tz,
           'anchor_date', e.anchor_date,
           'next_date', CASE WHEN p.commitment_status IN ('active', 'past_due')
                          THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END,
           'invoice_status', inv.invoice_status,
           'has_failed_invoice', COALESCE(inv.has_failed_invoice, false),
           'donor_id', p.donor_id,
           'donor_label', NULLIF(pg_catalog.btrim(dp.display_name), ''),
           'needs_proof', p.needs_proof,
           'cases', COALESCE(oc.items, '[]'::jsonb)
         ) ORDER BY p.created_at DESC, p.id), '[]'::jsonb)
    INTO v_rows
    FROM "picked" AS p
    JOIN "cohort" AS c ON c.group_id = p.id
    JOIN "epoch" AS e ON e.cohort_id = c.id
    JOIN "lines" AS ln ON ln.group_id = p.id
    LEFT JOIN public.donors AS d ON d.tenant_id = v_ctx.tenant_id AND d.id = p.donor_id
    LEFT JOIN public.parties AS dp ON dp.tenant_id = d.tenant_id AND dp.id = d.party_id
    LEFT JOIN "invoice" AS inv ON inv.group_id = p.id
    LEFT JOIN "open_cases" AS oc ON oc.group_id = p.id;

  RETURN v_rows;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.cancel_recurring_staff(p_tenant uuid, p_group uuid, p_reason text, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_group public.recurring_groups;
  v_cohort public.recurring_cohorts;
  v_idem text;
  v_sub text;
  v_seq bigint;
  v_params jsonb;
  v_op uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_reason := pg_catalog.btrim(p_reason);

  IF p_group IS NULL OR p_rev IS NULL THEN
    RAISE EXCEPTION 'recurring_cancel_input_invalid' USING ERRCODE = '22023';
  END IF;

  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'recurring_cancel_reason_invalid' USING ERRCODE = '22023';
  END IF;

  IF p_key IS NULL OR (p_key COLLATE "C" ~ '^[A-Za-z0-9:_./-]{16,200}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'recurring_cancel_key_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT g.* INTO v_group
    FROM public.recurring_groups AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_group
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'recurring_group_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_idem := 'rec:' || v_group.id::text || ':cancel';

  IF v_group.commitment_status IN ('cancelled', 'not_started') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_ended', 'group_id', v_group.id, 'status', v_group.commitment_status,
      'revision', v_group.commitment_revision, 'op_id', NULL);
  END IF;

  IF v_group.commitment_status = 'stop_pending' THEN
    SELECT c.* INTO v_cohort
      FROM public.recurring_cohorts AS c
     WHERE c.tenant_id = v_ctx.tenant_id
       AND c.group_id = v_group.id
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 1
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'recurring_control_lost' USING ERRCODE = '55000';
    END IF;

    v_op := private.recurring_resend_cancel(v_ctx.tenant_id, v_cohort.id);

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_stopping', 'group_id', v_group.id, 'status', v_group.commitment_status,
      'revision', v_group.commitment_revision, 'op_id', v_op);
  END IF;

  IF v_group.commitment_revision <> p_rev THEN
    RAISE EXCEPTION 'stale_recurring_revision' USING ERRCODE = '40001';
  END IF;

  SELECT c.* INTO v_cohort
    FROM public.recurring_cohorts AS c
   WHERE c.tenant_id = v_ctx.tenant_id
     AND c.group_id = v_group.id
   ORDER BY c.created_at DESC, c.id DESC
   LIMIT 1
     FOR UPDATE;

  IF NOT FOUND OR v_cohort.ctrl_state <> 'managed' OR v_cohort.livemode THEN
    RAISE EXCEPTION 'recurring_control_lost' USING ERRCODE = '55000';
  END IF;

  SELECT l.sub_id INTO v_sub
    FROM public.recurring_execution_legs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.cohort_id = v_cohort.id
     AND l.is_current
     AND l.sub_id IS NOT NULL
   ORDER BY l.leg_index DESC
   LIMIT 1;

  IF v_sub IS NULL THEN
    RAISE EXCEPTION 'recurring_subscription_not_started' USING ERRCODE = '55000';
  END IF;

  SELECT COALESCE(pg_catalog.max(o.cohort_seq), 0) + 1 INTO v_seq
    FROM public.recurring_provider_ops AS o
   WHERE o.tenant_id = v_ctx.tenant_id
     AND o.cohort_id = v_cohort.id;

  v_params := pg_catalog.jsonb_build_object('subscription', v_sub, 'invoice_now', false, 'prorate', false);

  INSERT INTO public.recurring_provider_ops (
    tenant_id, group_id, cohort_id, cohort_seq, binding_id, provider_account_id, livemode,
    request_kind, idem_key, key_digest, req_params, req_digest, status, attempts, max_attempts,
    next_at, unknown_out)
  VALUES (
    v_ctx.tenant_id, v_group.id, v_cohort.id, v_seq, v_cohort.binding_id, v_cohort.provider_account_id,
    v_cohort.livemode, 'cancel_subscription', v_idem,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to('staff_cancel:' || p_key, 'UTF8')), 'hex'),
    v_params,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_params::text, 'UTF8')), 'hex'),
    'queued', 0, 8, pg_catalog.now(), false)
  ON CONFLICT (tenant_id, idem_key) DO NOTHING
  RETURNING id INTO v_op;

  IF v_op IS NULL THEN
    SELECT o.id INTO v_op
      FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.idem_key = v_idem;
  END IF;

  UPDATE public.recurring_occurrences AS r
     SET status = 'cancelled', updated_at = pg_catalog.now()
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.status = 'scheduled'
     AND r.cohort_id IN (
       SELECT c.id FROM public.recurring_cohorts AS c
        WHERE c.tenant_id = v_ctx.tenant_id AND c.group_id = v_group.id);

  UPDATE public.recurring_groups AS g
     SET commitment_status = 'stop_pending',
         cancel_at = pg_catalog.now(),
         cancel_kind = 'staff',
         cancel_user_id = v_ctx.actor_id,
         cancel_reason = v_reason,
         commitment_revision = g.commitment_revision + 1,
         updated_at = pg_catalog.now()
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = v_group.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'stop_requested', 'group_id', v_group.id, 'status', 'stop_pending',
    'revision', v_group.commitment_revision + 1, 'op_id', v_op);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL, p_limit integer DEFAULT 100)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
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

  WITH "support" AS (
    SELECT g.id AS group_id,
           g.created_at,
           g.commitment_status,
           g.currency,
           l.id AS line_id,
           CASE
             WHEN g.is_anonymous IS FALSE
              AND g.donor_id IS NOT NULL
              AND private.donor_is_restricted_by_id(g.tenant_id, g.donor_id) IS FALSE
              AND private.donor_is_anonymous_to_recipient_by_id(g.tenant_id, g.donor_id) IS FALSE
             THEN g.donor_id
           END AS donor_id,
           (SELECT COALESCE(b.active_cents, t.amount_cents)
              FROM public.recurring_line_terms AS t
              JOIN public.recurring_cohorts AS c ON c.tenant_id = t.tenant_id AND c.group_id = t.group_id
              LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
              LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
             WHERE t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.id AND t.by_kind = 'intake'
             ORDER BY t.version_num DESC
             LIMIT 1) AS amount_cents
      FROM public.recurring_lines AS l
      JOIN public.recurring_groups AS g ON g.tenant_id = l.tenant_id AND g.id = l.group_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.missionary_id = v_worker
       AND l.status = 'active'
       AND g.needs_proof IS FALSE
  ), "shown" AS (
    SELECT s.*
      FROM "support" AS s
     WHERE s.amount_cents IS NOT NULL
       AND (p_donor_ids IS NULL OR s.donor_id = ANY (p_donor_ids))
     ORDER BY s.created_at DESC, s.line_id
     LIMIT v_limit
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'donor_id', s.donor_id,
           'amount_cents', s.amount_cents,
           'currency', s.currency,
           'status', s.commitment_status,
           'next_date', CASE WHEN s.commitment_status IN ('active', 'past_due') THEN (
             SELECT private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date)
               FROM public.recurring_cohorts AS c
               JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
              WHERE c.tenant_id = v_ctx.tenant_id
                AND c.group_id = s.group_id
              ORDER BY c.created_at DESC, c.id DESC, e.epoch_num DESC
              LIMIT 1) END,
           'invoice_status', (
             SELECT i.invoice_status
               FROM public.recurring_invoices AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.group_id = s.group_id
              ORDER BY i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
                       i.created_at DESC, i.id DESC
              LIMIT 1)
         ) ORDER BY s.created_at DESC, s.line_id), '[]'::jsonb)
    INTO v_rows
    FROM "shown" AS s;

  RETURN v_rows;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
