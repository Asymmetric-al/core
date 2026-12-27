-- AL-2671 (foundation review FR-113, FR-115). The staff gift panel shows the
-- monthly commitment a gift came from, and the staff list of monthly gifts
-- says when the giver asked to be anonymous.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace a tenant_guard function. issue=AL-2671
--
-- public.staff_gift_commitment(p_donation_id uuid) is new (SECURITY DEFINER,
-- owner postgres, empty search_path, EXECUTE for authenticated only). Its
-- caller check is the one public.staff_contribution_list has. It answers
--   - linked false: no monthly invoice links this gift, or the gift is not
--     one of the caller's organization;
--   - linked true, commitment null: a monthly gift whose commitment the
--     caller may not see. Nothing else, not even the commitment's id, because
--     one id joins every gift of one giver;
--   - linked true and the commitment, in the figures of
--     tenant_guard.staff_recurring_commitments: status, amount, currency,
--     labels and next date (the one after a skipped gift), with the number
--     of its gifts and the latest gift date. An unposted gift still waiting
--     for its date is counted and gives no date.
-- The commitment is withheld from
--   - every reader when its donor, or the gift's donor, is restricted;
--   - staff other than finance and the organization's administrator when the
--     commitment or the gift is anonymous, or when either donor turned on
--     defaultAnonymousToPublic or defaultAnonymousToRecipient, the rule of
--     the list (AL-3547). For them the count and the latest date leave out
--     anonymous gifts.
-- A donor matched only by email (needs_proof) does not withhold it: the
-- gift's own panel already names that donor. A restricted worker is named by
-- the public alias. No provider id is returned.
--
-- tenant_guard.staff_recurring_commitments keeps its body of 20270313070000,
-- signature, marks, owner and grants, and adds one key, is_anonymous: null
-- whenever the list withholds the donor, so it never says why. The running
-- release drops a key it does not know.
--
-- No row is rewritten and no table is locked. The file runs in one
-- transaction; a second run stops at the first check and changes nothing.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.staff_gift_commitment(uuid)') IS NOT NULL
--   AND pg_get_functiondef('tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)'::regprocedure) LIKE '%''is_anonymous''%'
--   AND has_function_privilege('authenticated', 'tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)', 'EXECUTE')
--   AND NOT has_function_privilege('anon', 'tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: run rollback_20270349010000_al2671_staff_gift_commitment.sql as the
-- migrating postgres role. It restores the list of 20270313070000 and drops
-- the reader. The application reads both, so it can stay.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)'))
     IS DISTINCT FROM '6fd47b43970184c6de7e57aff99918b7' THEN
    RAISE EXCEPTION 'Unexpected definition of tenant_guard.staff_recurring_commitments'
      USING HINT = 'This migration replaces the body of 20270313070000. Rebase it on the current body.';
  END IF;
END
$check$;

CREATE FUNCTION public.staff_gift_commitment(p_donation_id uuid)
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
    SELECT private.recurring_skip_facts(v_tenant, c.id,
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
           'status', g.commitment_status,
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

ALTER FUNCTION public.staff_gift_commitment(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.staff_gift_commitment(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.staff_gift_commitment(uuid) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_finance boolean;
  v_limit integer;
  v_rows jsonb;
  v_after uuid;
  v_after_at timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  v_finance := v_ctx.staff_role IS NOT DISTINCT FROM 'finance'
    OR 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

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
    SELECT g.id, g.commitment_status, g.commitment_revision, g.currency, g.needs_proof, g.cover_fees, g.created_at, g.is_anonymous,
           CASE WHEN g.donor_id IS NOT NULL AND NOT g.needs_proof
                 AND private.donor_is_restricted_by_id(g.tenant_id, g.donor_id) IS FALSE
                 AND (v_finance OR (NOT g.is_anonymous
                   AND private.donor_chose_anonymity_by_id(g.tenant_id, g.donor_id) IS FALSE))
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
           CASE WHEN c.ctrl_state = 'quarantined' THEN 'quarantined'
                WHEN b.status = 'disconnected' OR c.livemode THEN 'control_lost'
                ELSE c.ctrl_state END AS ctrl_state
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
  ), "skips" AS (
    SELECT c.group_id,
           private.recurring_skip_facts(v_ctx.tenant_id, c.id,
             CASE WHEN p.commitment_status IN ('active', 'past_due')
                  THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END) AS facts
      FROM "picked" AS p
      JOIN "cohort" AS c ON c.group_id = p.id
      JOIN "epoch" AS e ON e.cohort_id = c.id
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
           'next_date', sk.facts -> 'next_date',
           'skip', sk.facts -> 'skip',
           'skipped_dates', sk.facts -> 'skipped_dates',
           'invoice_status', inv.invoice_status,
           'has_failed_invoice', COALESCE(inv.has_failed_invoice, false),
           'donor_id', p.donor_id,
           'donor_label', NULLIF(pg_catalog.btrim(dp.display_name), ''),
           'needs_proof', p.needs_proof,
           'is_anonymous', CASE WHEN p.donor_id IS NOT NULL THEN p.is_anonymous END,
           'cases', COALESCE(oc.items, '[]'::jsonb)
         ) ORDER BY p.created_at DESC, p.id), '[]'::jsonb)
    INTO v_rows
    FROM "picked" AS p
    JOIN "cohort" AS c ON c.group_id = p.id
    JOIN "epoch" AS e ON e.cohort_id = c.id
    JOIN "lines" AS ln ON ln.group_id = p.id
    JOIN "skips" AS sk ON sk.group_id = p.id
    LEFT JOIN public.donors AS d ON d.tenant_id = v_ctx.tenant_id AND d.id = p.donor_id
    LEFT JOIN public.parties AS dp ON dp.tenant_id = d.tenant_id AND dp.id = d.party_id
    LEFT JOIN "invoice" AS inv ON inv.group_id = p.id
    LEFT JOIN "open_cases" AS oc ON oc.group_id = p.id;

  RETURN v_rows;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
