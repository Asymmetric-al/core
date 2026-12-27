-- AL-3338 (follow-up from #3482). Preserve quarantined recurring gift cohorts
-- across disconnects, staff and donor reads, and staff invoice-case adoption.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace tenant_guard functions. issue=AL-3338
--
-- 1. private.park_disconnected_recurring_ops() transitions only managed cohorts
--    to control_lost when a payment binding disconnects, leaving quarantined
--    cohorts quarantined while still parking queued and retry_wait provider ops.
-- 2. private.recurring_donor_page(uuid, uuid, integer, uuid, boolean) gives
--    quarantined precedence over disconnected, pending or live-mode masking so
--    both donor_recurring_commitments and donor_live_recurring_commitments keep
--    ctrl_state = 'quarantined'.
-- 3. tenant_guard.adopt_recurring_invoice_case(uuid, uuid, jsonb, text) locks
--    the invoice's cohort FOR SHARE after the group lock and refuses open cases
--    whose cohort is not managed or control_lost (55000). Already-adopted
--    replays keep their idempotent answer.
-- 4. tenant_guard.staff_recurring_commitments(uuid, uuid, text, integer) keeps
--    AL-3547's finance donor visibility and gives quarantined precedence over
--    disconnected or live-mode masking so staff see View only instead of a
--    control_lost adoption form.
--
-- All four functions keep their signatures, return types, marks, owners and
-- EXECUTE grants. No table is locked or rewritten.
--
-- Read-only check:
-- Check begins
-- SELECT pg_get_functiondef('private.park_disconnected_recurring_ops()'::regprocedure) LIKE '%ctrl_state=''managed''%'
--   AND pg_get_functiondef('private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)'::regprocedure) LIKE '%c.ctrl_state=''quarantined''%'
--   AND pg_get_functiondef('tenant_guard.adopt_recurring_invoice_case(uuid,uuid,jsonb,text)'::regprocedure) LIKE '%v_ctrl_state NOT IN (''managed'', ''control_lost'')%'
--   AND pg_get_functiondef('tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)'::regprocedure) LIKE '%c.ctrl_state = ''quarantined''%'
--   AND has_function_privilege('authenticated', 'tenant_guard.adopt_recurring_invoice_case(uuid,uuid,jsonb,text)', 'EXECUTE')
--   AND has_function_privilege('authenticated', 'tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)', 'EXECUTE')
--   AND has_function_privilege('tenant_guard', 'private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)', 'EXECUTE')
--   AND NOT has_function_privilege('authenticated', 'private.park_disconnected_recurring_ops()', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: run rollback_20270268160800_al3338_quarantined_recurring_cohorts.sql
-- as the migrating postgres role only while no cohort is quarantined; once
-- quarantined cohorts exist, keep this fix and repair forward because the
-- restored disconnect trigger overwrites quarantined cohorts with control_lost.
-- It restores the four prior function bodies from 20270231010000,
-- 20270232010000, 20270233010000 and 20270268051000.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION private.park_disconnected_recurring_ops()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  UPDATE public.recurring_cohorts SET ctrl_state='control_lost', updated_at=clock_timestamp()
   WHERE tenant_id=NEW.tenant_id AND binding_id=NEW.id
     AND provider_account_id=NEW.provider_account_ref AND livemode=NEW.livemode
     AND ctrl_state='managed';
  UPDATE public.recurring_provider_ops SET status='parked', parked_at=clock_timestamp(),
         park_reason='binding_disconnected', updated_at=clock_timestamp()
   WHERE tenant_id=NEW.tenant_id AND binding_id=NEW.id
     AND provider_account_id=NEW.provider_account_ref AND livemode=NEW.livemode
     AND status IN ('queued','retry_wait');
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH visible AS NOT MATERIALIZED (
    SELECT r.*,r.commitment_status IN ('active','past_due','stop_pending') AS current_gift
      FROM public.recurring_groups r
     WHERE r.tenant_id=p_tenant AND r.donor_id=p_donor AND NOT r.needs_proof
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'group_id',g.id,'status',g.commitment_status,'revision',g.commitment_revision,
    'stop_failed',g.commitment_status='stop_pending' AND EXISTS (
      SELECT FROM public.recurring_provider_ops o
       WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='cancel_subscription'
         AND o.status IN ('dead_letter','refused','abandoned','parked')
         AND NOT (o.status='parked' AND o.park_reason IS NOT DISTINCT FROM 'binding_disconnected'
                  AND (c.ctrl_state<>'managed' OR b.status='disconnected'))),
    'amount_change',(SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status IN ('dead_letter','refused','abandoned') THEN 'failed'
      WHEN o.status<>'linked' THEN 'pending' END
      FROM public.recurring_provider_ops o
      WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='update_item_amount'
      ORDER BY o.cohort_seq DESC LIMIT 1),
    'ctrl_state',CASE WHEN c.ctrl_state='quarantined' THEN 'quarantined'
                      WHEN b.status NOT IN ('active','restricted') OR c.livemode THEN 'control_lost'
                      ELSE c.ctrl_state END,
    'can_request_stop',NOT c.livemode AND g.commitment_status IN ('active','past_due')
      AND c.ctrl_state IN ('managed','control_lost') AND b.status IN ('active','restricted','disconnected')
      AND EXISTS (SELECT 1 FROM public.recurring_execution_legs leg
                   WHERE leg.tenant_id=p_tenant AND leg.cohort_id=c.id AND leg.is_current AND leg.sub_id IS NOT NULL),
    'can_edit',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due'),
    'currency',g.currency,'cover_fees',g.cover_fees,'amount_cents',lines.total,'lines',lines.items,
    'giving_tz',e.giving_tz,'anchor_date',e.anchor_date,
    'next_date',CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(p_tenant,c.id) END,
    'invoice_status',(SELECT i.invoice_status FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant AND i.group_id=g.id
        ORDER BY (i.invoice_status='payment_failed') DESC,i.period_start DESC NULLS LAST,i.created_at DESC,i.id LIMIT 1),
    'card_change',card.outcome,
    -- A confirmed replacement leaves the previous card summary on the cohort.
    'pm_brand',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_brand END,
    'pm_last4',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_last4 END,
    'pm_exp_month',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_exp_month END,
    'pm_exp_year',CASE WHEN card.replaced IS NOT TRUE THEN c.pm_exp_year END
  ) ORDER BY g.current_gift DESC,g.created_at DESC,g.id DESC),'[]'::jsonb)
  FROM (
    SELECT v.* FROM visible v
     WHERE p_after IS NULL OR (v.current_gift,v.created_at,v.id) < (
       SELECT coalesce(p_after_current,a.current_gift),a.created_at,a.id FROM visible a WHERE a.id=p_after
     )
     ORDER BY v.current_gift DESC,v.created_at DESC,v.id DESC
     LIMIT least(greatest(coalesce(p_limit,50),1),100)
  ) g
  JOIN public.recurring_cohorts c ON c.tenant_id=p_tenant AND c.group_id=g.id AND c.binding_id=g.binding_id
    AND c.provider_account_id=g.provider_account_id AND c.livemode=g.livemode
  JOIN public.payment_account_bindings b ON b.tenant_id=p_tenant AND b.id=c.binding_id
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status='linked' THEN 'succeeded'
      WHEN o.status IN ('refused','dead_letter','abandoned') THEN 'failed'
      ELSE 'pending' END AS outcome,
      bool_or(o.status='linked') OVER () AS replaced
      FROM public.recurring_provider_ops o
     WHERE o.tenant_id=p_tenant AND o.group_id=g.id AND o.cohort_id=c.id
       AND o.request_kind='set_payment_method'
     ORDER BY o.cohort_seq DESC LIMIT 1
  ) card ON true
  JOIN LATERAL (
    SELECT giving_tz,anchor_date FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fees'
                   WHEN l.fund_id IS NOT NULL THEN coalesce(f.name,'Fund')
                   ELSE coalesce(private.worker_public_name_in_tenant(p_tenant,l.missionary_id),'Missionary support') END
    ) ORDER BY l.line_num) AS items
    FROM public.recurring_lines l
    LEFT JOIN public.funds f ON f.tenant_id=p_tenant AND f.id=l.fund_id
    JOIN LATERAL (
      SELECT coalesce(i.active_cents,v.amount_cents) AS amount_cents
      FROM public.recurring_line_terms v
      LEFT JOIN public.recurring_execution_legs x ON x.tenant_id=v.tenant_id AND x.cohort_id=c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings i ON i.tenant_id=v.tenant_id AND i.leg_id=x.id AND i.line_id=v.line_id AND i.is_current
      WHERE v.tenant_id=p_tenant AND v.group_id=g.id AND v.line_id=l.id AND v.by_kind='intake'
      ORDER BY v.version_num DESC LIMIT 1
    ) t ON true
    WHERE l.tenant_id=p_tenant AND l.group_id=g.id
  ) lines ON lines.total IS NOT NULL;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ctx tenant_guard.command_context;
  v_reason text;
  g record;
  v_ctrl_state text;
  inv record;
  k record;
  v_line jsonb;
  v_line_id uuid;
  v_seen uuid[];
  v_funds uuid[];
  v_eligible integer;
  v_lines jsonb;
  v_total bigint;
  v_fund uuid;
  v_worker uuid;
  v_fee boolean;
  v_submitted_fee jsonb;
  v_paid_fee jsonb;
  v_cents bigint;
  v_event_name text;
  v_giver_holds jsonb;
  v_gift jsonb;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.use_provider_actions');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select an assignment' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.use_provider_actions');
  v_seen := ARRAY[]::uuid[];
  v_funds := ARRAY[]::uuid[];
  v_lines := '[]'::jsonb;
  v_total := 0;

  v_reason := pg_catalog.btrim(p_reason);
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'A reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT x.id, x.donor_id, x.legal_entity_id, x.cover_fees
    INTO g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = (
       SELECT i.group_id
         FROM public.recurring_invoice_cases AS c
         JOIN public.recurring_invoices AS i ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
        WHERE c.tenant_id = p_tenant
          AND c.id = p_case)
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Case unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT y.ctrl_state
    INTO STRICT v_ctrl_state
    FROM public.recurring_cohorts AS y
    JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
    JOIN public.recurring_invoices AS i ON i.tenant_id = z.tenant_id AND i.leg_id = z.id
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR SHARE OF y;

  SELECT i.id, i.pi_id, i.donation_id, i.occurrence_id
    INTO STRICT inv
    FROM public.recurring_invoices AS i
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE OF i;

  SELECT c.id, c.kind, c.event_id, c.paid_cents, c.currency, c.resolved_at, c.res_outcome, c.adopted_id
    INTO STRICT k
    FROM public.recurring_invoice_cases AS c
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE;

  IF k.res_outcome = 'adopted' THEN
    v_gift := pg_catalog.jsonb_build_object(
      'case_id', k.id,
      'donation_id', k.adopted_id,
      'staged_gift_id', (SELECT s.id FROM public.staged_gifts AS s
                          WHERE s.tenant_id = p_tenant AND s.donation_id = k.adopted_id));

    -- The immutable intake stores destinations and amounts, not recurring
    -- line ids. Compare their multisets, retaining the fee flag and duplicates.
    RETURN (
      SELECT v_gift || CASE
        WHEN pg_catalog.count(*) = pg_catalog.count(DISTINCT s.id)
         AND pg_catalog.jsonb_agg(s.allocation ORDER BY s.allocation) = (
           SELECT pg_catalog.jsonb_agg(r.allocation ORDER BY r.allocation)
             FROM (
               SELECT pg_catalog.jsonb_build_array(d.fund_id, d.missionary_id, d.is_fee_cover, d.amount) AS allocation
                 FROM public.donation_intake_lines AS d
                WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id
             ) AS r)
        THEN pg_catalog.jsonb_build_object('outcome', 'already_adopted')
        ELSE pg_catalog.jsonb_build_object('outcome', 'allocation_conflict', 'recorded_lines', (
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'line_id', (SELECT l.id FROM public.recurring_lines AS l
                         WHERE l.tenant_id = p_tenant AND l.group_id = g.id
                           AND l.fund_id IS NOT DISTINCT FROM d.fund_id
                           AND l.missionary_id IS NOT DISTINCT FROM d.missionary_id
                           AND l.is_fee_cover = d.is_fee_cover
                         ORDER BY l.line_num LIMIT 1),
            'amount_cents', d.amount) ORDER BY d.line_number)
            FROM public.donation_intake_lines AS d
           WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id))
      END
      FROM (
        SELECT l.id,
               pg_catalog.jsonb_build_array(l.fund_id, l.missionary_id, l.is_fee_cover, x.value -> 'amount_cents') AS allocation
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END
          ) AS x
          LEFT JOIN public.recurring_lines AS l
            ON l.tenant_id = p_tenant AND l.group_id = g.id
           AND l.id::text = pg_catalog.lower(x.value ->> 'line_id')
      ) AS s
    );
  END IF;

  IF k.resolved_at IS NOT NULL
     OR v_ctrl_state NOT IN ('managed', 'control_lost')
     OR k.kind NOT IN ('amount_mismatch', 'unexpected_period')
     OR inv.donation_id IS NOT NULL
     OR inv.pi_id IS NULL
     OR k.paid_cents <= 0 THEN
    RAISE EXCEPTION 'Case is unavailable for adoption' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT x.value FROM pg_catalog.jsonb_array_elements(p_lines) AS x LOOP
    IF (pg_catalog.jsonb_typeof(v_line) = 'object'
        AND v_line - ARRAY['line_id', 'amount_cents'] = '{}'::jsonb
        AND pg_catalog.jsonb_typeof(v_line -> 'line_id') = 'string'
        AND (v_line ->> 'line_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND pg_catalog.jsonb_typeof(v_line -> 'amount_cents') = 'number'
        AND (v_line ->> 'amount_cents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
    END IF;
    v_line_id := (v_line ->> 'line_id')::uuid;
    v_cents := (v_line ->> 'amount_cents')::bigint;
    SELECT l.fund_id, l.missionary_id, l.is_fee_cover
      INTO v_fund, v_worker, v_fee
      FROM public.recurring_lines AS l
     WHERE l.tenant_id = p_tenant
       AND l.group_id = g.id
       AND l.legal_entity_id = g.legal_entity_id
       AND l.id = v_line_id
       FOR SHARE;
    IF NOT FOUND OR v_line_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
    END IF;
    v_seen := pg_catalog.array_append(v_seen, v_line_id);
    IF v_fee THEN
      PERFORM f.id FROM public.funds AS f
       WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
         AND f.id = v_fund AND f.is_reserved_fee_cover AND f.currency = k.currency
       FOR SHARE;
      IF NOT FOUND OR NOT g.cover_fees THEN
        RAISE EXCEPTION 'Fee cover target unavailable' USING ERRCODE = '22023';
      END IF;
      v_submitted_fee := pg_catalog.jsonb_build_object(
        'line_id', v_line_id, 'fund_id', v_fund, 'amount_cents', v_cents);
    ELSIF v_fund IS NOT NULL AND v_fund <> ALL(v_funds) THEN
      v_funds := pg_catalog.array_append(v_funds, v_fund);
    END IF;
    v_total := v_total + v_cents;
    v_lines := v_lines || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'line_id', v_line_id, 'fund_id', v_fund, 'missionary_id', v_worker,
      'is_fee_cover', v_fee, 'amount', v_cents));
  END LOOP;

  IF v_total <> k.paid_cents THEN
    RAISE EXCEPTION 'Allocations must equal the collected amount' USING ERRCODE = '22023';
  END IF;

  -- A closed fund is never a new choice. The stop had to precede closure,
  -- so a payment before that stop is historical even if reported later.
  -- The fund's updated_at alone can move when someone edits its details.
  PERFORM f.id FROM public.funds AS f
   WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
     AND f.id = ANY(v_funds) AND f.currency = k.currency
     AND NOT f.is_reserved_fee_cover
     AND ((f.is_active AND f.public_visibility <> 'hidden')
       OR (NOT f.is_active AND f.fund_kind = 'organization' AND k.kind = 'amount_mismatch' AND EXISTS (
       SELECT FROM public.recurring_invoices AS i
       JOIN public.recurring_groups AS stopped ON stopped.tenant_id = i.tenant_id AND stopped.id = i.group_id
       JOIN public.recurring_invoice_effects AS fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
         AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
       JOIN (
         SELECT e.tenant_id, e.id,
                e.raw_payload #> '{data,object,lines,data}' AS items,
                e.raw_payload #> '{data,object,lines,has_more}' AS has_more,
                e.raw_payload #>> '{data,object,status_transitions,paid_at}' AS paid_at
           FROM public.stripe_connect_events AS e
       ) AS evidence ON evidence.tenant_id = fx.tenant_id AND evidence.id = fx.event_id
       WHERE i.tenant_id = p_tenant AND i.id = inv.id AND i.group_id = g.id AND i.currency = k.currency
         AND fx.event_id = k.event_id AND fx.effect_kind = 'paid' AND fx.amount_cents = k.paid_cents
         AND stopped.ended_at <= f.updated_at
         AND CASE WHEN evidence.paid_at IS NULL THEN fx.provider_at
                  WHEN evidence.paid_at ~ '^[1-9][0-9]{0,10}$'
                  THEN pg_catalog.to_timestamp(evidence.paid_at::double precision)
             END < pg_catalog.date_trunc('second', stopped.ended_at)
         AND evidence.has_more = 'false'::jsonb
         -- Require a bijection between the complete paid items and the
         -- submitted split, using the destinations sealed for this invoice.
         AND CASE WHEN pg_catalog.jsonb_typeof(evidence.items) = 'array' THEN (
           SELECT pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(evidence.items)
              AND pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_lines)
             FROM pg_catalog.jsonb_array_elements(evidence.items) AS item
             JOIN public.recurring_item_bindings AS b
               ON b.tenant_id = i.tenant_id AND b.leg_id = i.leg_id
              AND b.item_id = item.value #>> '{parent,subscription_item_details,subscription_item}'
             JOIN public.recurring_line_terms AS term
               ON term.tenant_id = i.tenant_id AND term.group_id = i.group_id AND term.line_id = b.line_id
              AND term.term_rev = (
                SELECT pg_catalog.max(t.term_rev)
                  FROM public.recurring_line_terms AS t
                 WHERE t.tenant_id = i.tenant_id AND t.group_id = i.group_id
                   AND t.line_id = b.line_id AND t.term_rev <= i.term_rev
              )
            WHERE item.value ->> 'currency' = k.currency
              AND v_lines @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'line_id', b.line_id, 'fund_id', term.fund_id, 'missionary_id', term.missionary_id,
                'is_fee_cover', term.is_fee_cover, 'amount', item.value -> 'amount'))
         ) END
     )))
   ORDER BY f.id FOR SHARE;
  GET DIAGNOSTICS v_eligible = ROW_COUNT;
  IF v_eligible <> pg_catalog.cardinality(v_funds) THEN
    RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
  END IF;

  SELECT e.stripe_event_id, e.processing_outcome -> 'fee_cover',
         CASE WHEN pg_catalog.jsonb_typeof(e.processing_outcome -> 'giver_holds') = 'array'
              THEN e.processing_outcome -> 'giver_holds' ELSE '[]'::jsonb END
    INTO v_event_name, v_paid_fee, v_giver_holds
    FROM public.stripe_connect_events AS e
   WHERE e.tenant_id = p_tenant
     AND e.id = k.event_id;

  IF g.cover_fees AND (v_submitted_fee IS NULL OR v_submitted_fee IS DISTINCT FROM v_paid_fee) THEN
    RAISE EXCEPTION 'Fee cover must match the verified invoice line' USING ERRCODE = '22023';
  END IF;

  v_gift := private.recurring_gift(p_tenant, g.id, v_lines, k.paid_cents, k.currency, inv.pi_id, g.donor_id,
    v_event_name, COALESCE(v_giver_holds, '[]'::jsonb) || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'provider_adoption_review',
      'details', pg_catalog.jsonb_build_object('case_id', k.id, 'event_id', k.event_id))));

  UPDATE public.recurring_invoice_cases AS c
     SET resolved_at = pg_catalog.clock_timestamp(),
         res_outcome = 'adopted',
         res_user_id = ctx.actor_id,
         res_assignment_id = ctx.assignment_id,
         res_reason = v_reason,
         adopted_id = (v_gift ->> 'donation_id')::uuid,
         updated_at = pg_catalog.clock_timestamp()
   WHERE c.tenant_id = p_tenant
     AND c.id = k.id;

  UPDATE public.recurring_invoices AS i
     SET donation_id = (v_gift ->> 'donation_id')::uuid,
         invoice_status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant
     AND i.id = inv.id;

  UPDATE public.recurring_occurrences AS o
     SET status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE o.tenant_id = p_tenant
     AND o.id = inv.occurrence_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant, ctx.actor_id, 'recurring_invoice_case_adopted', 'recurring_invoice_case', k.id::text,
    pg_catalog.jsonb_build_object('donation_id', v_gift -> 'donation_id', 'assignment_id', ctx.assignment_id));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'adopted',
    'case_id', k.id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id');
END;
$$;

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
    SELECT g.id, g.commitment_status, g.commitment_revision, g.currency, g.needs_proof, g.cover_fees, g.created_at,
           CASE WHEN g.donor_id IS NOT NULL AND NOT g.needs_proof
                 AND private.donor_is_restricted_by_id(g.tenant_id, g.donor_id) IS FALSE
                 AND (v_finance OR (NOT g.is_anonymous
                   AND private.donor_is_anonymous_to_recipient_by_id(g.tenant_id, g.donor_id) IS FALSE))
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
