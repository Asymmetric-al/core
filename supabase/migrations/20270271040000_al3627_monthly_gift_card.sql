-- AL-3627. A monthly gift remembers the card that pays it. pm_brand,
-- pm_last4, pm_exp_month and pm_exp_year on public.recurring_cohorts had no
-- writer, so no donor saw the card or a warning before it expires.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace tenant_guard functions. issue=AL-3627
--
-- apply_invoice records the payment method the provider names for a paid
-- invoice, record_recurring_op_result the one a confirmed change saved, and
-- apply_subscription_state follows payment_method.updated and
-- payment_method.automatically_updated for the stored one. Those two types
-- join recurring_event_types, so the recurring schedule retries them. The
-- donor list no longer hides the card after a change: the change itself now
-- writes the new card, or empties the columns when its details are unknown.
--
-- A report older than a confirmed change, a later payment or a later report
-- of the same payment method changes nothing. No column is added: the change
-- operation, the invoice effects and the stored events keep those times. A
-- detail that is missing or malformed never raises, so the payment is
-- recorded as before.
--
-- The replaced functions keep their signatures, owners, marks and grants.
-- Two private helpers are new; only tenant_guard may run them. The running
-- release sends no payment method, which leaves the columns as they are, or
-- empty after a card change. No row is rewritten and no table is locked.
--
-- Read-only check:
-- Check begins
-- SELECT 'payment_method.automatically_updated' = ANY (public.recurring_event_types())
--   AND has_function_privilege('tenant_guard', 'private.record_recurring_card(uuid,uuid,uuid,timestamptz,jsonb,boolean)', 'EXECUTE')
--   AND NOT has_function_privilege('service_role', 'private.record_recurring_card(uuid,uuid,uuid,timestamptz,jsonb,boolean)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: run rollback_20270271040000_al3627_monthly_gift_card.sql as the
-- migrating postgres role after the application that routes payment_method
-- events is rolled back.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Answers no row unless all four details of a card are there and well formed.
CREATE FUNCTION private.recurring_card(p_method jsonb)
RETURNS TABLE(brand text, last4 text, exp_month integer, exp_year integer)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF (p_method ->> 'type' = 'card'
      AND pg_catalog.length(p_method #>> '{card,brand}') BETWEEN 1 AND 40
      AND p_method #>> '{card,last4}' ~ '^[0-9]{4}$'
      AND p_method #>> '{card,exp_month}' ~ '^([1-9]|1[0-2])$'
      AND p_method #>> '{card,exp_year}' ~ '^[1-9][0-9]{3}$') IS TRUE THEN
    brand := p_method #>> '{card,brand}';
    last4 := p_method #>> '{card,last4}';
    exp_month := (p_method #>> '{card,exp_month}')::integer;
    exp_year := (p_method #>> '{card,exp_year}')::integer;
    RETURN NEXT;
  END IF;
END;
$$;

-- The caller holds the cohort's row lock. p_paid marks a collected invoice:
-- only a payment can name another payment method than the stored one.
CREATE FUNCTION private.record_recurring_card(p_tenant uuid, p_cohort uuid, p_event uuid, p_at timestamptz, p_method jsonb, p_paid boolean)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c record;
  card record;
  v_pm text := p_method ->> 'id';
  v_same boolean;
BEGIN
  IF (v_pm ~ '^pm_[A-Za-z0-9]+$') IS NOT TRUE THEN
    RETURN false;
  END IF;

  SELECT x.group_id, x.provider_account_id, x.livemode, x.default_pm_id,
         x.pm_brand, x.pm_last4, x.pm_exp_month, x.pm_exp_year
    INTO STRICT c
    FROM public.recurring_cohorts AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_cohort;
  SELECT * INTO card FROM private.recurring_card(p_method);
  v_same := c.default_pm_id IS NOT DISTINCT FROM v_pm;

  IF v_same AND (card.last4 IS NULL
       OR (c.pm_brand, c.pm_last4, c.pm_exp_month, c.pm_exp_year)
          IS NOT DISTINCT FROM (card.brand, card.last4, card.exp_month, card.exp_year)) THEN
    RETURN false;
  END IF;
  IF NOT v_same AND NOT p_paid THEN
    RETURN false;
  END IF;

  -- Order comes from what Core already keeps: when a card change was
  -- confirmed, when the provider reported a later payment, and when it
  -- reported this payment method again.
  IF (NOT v_same OR c.pm_last4 IS NOT NULL) AND (
       EXISTS (
         SELECT FROM public.recurring_provider_ops AS o
          WHERE o.tenant_id = p_tenant
            AND o.cohort_id = p_cohort
            AND o.request_kind = 'set_payment_method'
            AND o.status = 'linked'
            AND o.updated_at >= p_at)
       OR EXISTS (
         SELECT FROM public.recurring_invoice_effects AS fx
           JOIN public.recurring_invoices AS i ON i.tenant_id = fx.tenant_id AND i.id = fx.inv_row_id
            AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
          WHERE fx.tenant_id = p_tenant
            AND i.group_id = c.group_id
            AND fx.effect_kind = 'paid'
            AND fx.event_id <> p_event
            AND fx.provider_at > p_at)
       OR (v_same AND EXISTS (
         SELECT FROM public.stripe_connect_events AS e
          WHERE e.tenant_id = p_tenant
            AND e.provider_account_id = c.provider_account_id
            AND e.livemode = c.livemode
            AND e.event_type IN ('payment_method.updated', 'payment_method.automatically_updated')
            AND e.processing_status = 'processed'
            AND e.id <> p_event
            AND e.event_created_at > p_at
            AND e.raw_payload #>> '{data,object,id}' = v_pm))
     ) THEN
    RETURN false;
  END IF;

  UPDATE public.recurring_cohorts AS x
     SET default_pm_id = v_pm,
         pm_brand = card.brand,
         pm_last4 = card.last4,
         pm_exp_month = card.exp_month,
         pm_exp_year = card.exp_year,
         updated_at = pg_catalog.clock_timestamp()
   WHERE x.tenant_id = p_tenant
     AND x.id = p_cohort;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION private.recurring_card(jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.record_recurring_card(uuid, uuid, uuid, timestamptz, jsonb, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.recurring_card(jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.record_recurring_card(uuid, uuid, uuid, timestamptz, jsonb, boolean) TO tenant_guard;

CREATE OR REPLACE FUNCTION public.recurring_event_types()
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
RETURN ARRAY['invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided',
             'customer.subscription.updated','customer.subscription.deleted',
             'payment_method.updated','payment_method.automatically_updated']::text[];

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
    'pm_brand',c.pm_brand,'pm_last4',c.pm_last4,'pm_exp_month',c.pm_exp_month,'pm_exp_year',c.pm_exp_year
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
      ELSE 'pending' END AS outcome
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

CREATE OR REPLACE FUNCTION tenant_guard.record_recurring_op_result(p_tenant_id uuid, p_op uuid, p_attempt integer, p_res jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  op public.recurring_provider_ops%ROWTYPE;
  leg public.recurring_execution_legs%ROWTYPE;
  cohort public.recurring_cohorts%ROWTYPE;
  product text;
  ts timestamptz;
  obj text;
  result text;
  payload jsonb;
  uncertain boolean;
  new_status text;
  reason text;
  rev integer;
  touched integer;
  claim_number integer;
  card record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  obj := p_res->>'providerObjectId';
  result := p_res->>'result';
  payload := '{}'::jsonb;
  SELECT a.recurring_product_id INTO product
    FROM public.recurring_provider_ops o
    JOIN public.payment_provider_accounts a ON a.tenant_id=o.tenant_id
     AND a.provider_account_id=o.provider_account_id AND a.livemode=o.livemode
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND NOT o.livemode FOR NO KEY UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid recurring anchor' USING ERRCODE='42501';
  END IF;
  IF result='refused' OR (result='succeeded' AND p_res->>'status'='canceled') THEN
    -- Match the group-before-cohort lock order used by subscription events.
    PERFORM 1 FROM public.recurring_groups g
      JOIN public.recurring_provider_ops o ON o.tenant_id=g.tenant_id AND o.group_id=g.id
     WHERE o.tenant_id=p_tenant_id AND o.id=p_op
       AND o.request_kind=CASE WHEN result='refused' THEN 'create_subscription' ELSE 'cancel_subscription' END
       FOR NO KEY UPDATE OF g;
  END IF;
  SELECT c.* INTO STRICT cohort FROM public.recurring_cohorts c
    JOIN public.recurring_provider_ops o ON o.tenant_id=c.tenant_id AND o.cohort_id=c.id
     AND (o.group_id,o.binding_id,o.provider_account_id,o.livemode)=(c.group_id,c.binding_id,c.provider_account_id,c.livemode)
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op FOR NO KEY UPDATE OF c;
  SELECT * INTO STRICT op FROM public.recurring_provider_ops
   WHERE tenant_id=p_tenant_id AND id=p_op FOR NO KEY UPDATE;
  SELECT * INTO STRICT leg FROM public.recurring_execution_legs
   WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND is_current
     AND provider_account_id=op.provider_account_id AND livemode=op.livemode FOR NO KEY UPDATE;
  ts := clock_timestamp();
  claim_number := op.attempts+coalesce((op.res_payload->>'prior_attempts')::integer,0);
  IF op.status='linked' AND claim_number=p_attempt AND op.obj_id=obj THEN
    RETURN (op.res_payload - 'prior_attempts') || jsonb_build_object('outcome','already_linked','op_id',p_op,'status','linked');
  END IF;
  IF op.status<>'sending' OR claim_number IS DISTINCT FROM p_attempt OR (op.lease_at>ts) IS NOT TRUE THEN
    RETURN jsonb_build_object('outcome','lease_lost','op_id',p_op,'status',op.status);
  END IF;

  IF op.request_kind='cancel_subscription' AND result='succeeded' AND p_res->>'status' IS DISTINCT FROM 'canceled' THEN
    result := 'unknown';
    p_res := jsonb_build_object('errorCode','stripe_unconfirmed');
  END IF;

  IF result='succeeded' THEN
    new_status := 'linked';
    uncertain := false;
    IF op.request_kind='disable_invoice_auto_advance' THEN
      IF (obj=op.req_params->>'invoice_id') IS NOT TRUE THEN
        RAISE EXCEPTION 'wrong invoice' USING ERRCODE='22023';
      END IF;
    ELSIF op.request_kind='create_subscription' THEN
      IF (leg.sub_id IS NULL AND obj=p_res->>'subscriptionId' AND obj ~ '^sub_[A-Za-z0-9]+$'
          AND p_res->>'latestInvoiceId' ~ '^in_[A-Za-z0-9]+$'
          AND (p_res->>'paymentIntentId' IS NULL OR p_res->>'paymentIntentId' ~ '^pi_[A-Za-z0-9]+$')
          AND p_res->>'productId' IS NOT NULL AND (product IS NULL OR product=p_res->>'productId')
          AND p_res->>'customerId' IS NOT NULL AND (cohort.customer_id IS NULL OR cohort.customer_id=p_res->>'customerId')
          AND jsonb_array_length(p_res->'items')>0) IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid recurring subscription' USING ERRCODE='22023';
      END IF;
      UPDATE public.payment_provider_accounts SET recurring_product_id=p_res->>'productId'
       WHERE tenant_id=p_tenant_id AND provider_account_id=op.provider_account_id
         AND livemode=op.livemode AND recurring_product_id IS NULL;
      UPDATE public.recurring_cohorts SET customer_id=p_res->>'customerId',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.cohort_id;
      UPDATE public.recurring_execution_legs SET sub_id=obj,p_status=p_res->>'status',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=leg.id;
      INSERT INTO public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,price_id,active_cents,is_current)
      SELECT p_tenant_id,leg.id,l.id,i->>'itemId',i->>'priceId',v.amount_cents,true
        FROM public.recurring_lines l JOIN public.recurring_line_terms v
          ON v.tenant_id=l.tenant_id AND v.line_id=l.id AND v.group_id=l.group_id AND v.version_num=1
        JOIN pg_catalog.jsonb_array_elements(p_res->'items') i ON i->>'lineId'=l.id::text
       WHERE l.tenant_id=p_tenant_id AND l.group_id=op.group_id;
      GET DIAGNOSTICS touched=ROW_COUNT;
      IF touched<>jsonb_array_length(p_res->'items') OR touched<>(
        SELECT count(*) FROM public.recurring_lines WHERE tenant_id=p_tenant_id AND group_id=op.group_id
      ) THEN
        RAISE EXCEPTION 'incomplete item mapping' USING ERRCODE='22023';
      END IF;
      payload := jsonb_build_object('sub_id',obj,'latest_invoice_id',p_res->>'latestInvoiceId','pi_id',p_res->>'paymentIntentId');
    ELSIF (obj=leg.sub_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'wrong subscription' USING ERRCODE='22023';
    ELSIF op.request_kind='cancel_subscription' THEN
      -- The verified reply is stop proof. Older snapshots, including unpaid,
      -- cannot supersede that observation. A webhook may already have won.
      UPDATE public.recurring_execution_legs
         SET p_status='canceled',last_event_at=greatest(last_event_at,ts),updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=leg.id AND p_status IS DISTINCT FROM 'canceled';
      UPDATE public.recurring_groups
         SET commitment_status='cancelled',ended_at=coalesce(ended_at,ts),
             ended_reason=coalesce(ended_reason,CASE cancel_kind
               WHEN 'donor' THEN 'donor_cancelled' WHEN 'staff' THEN 'staff_cancelled' ELSE 'provider_cancelled' END),
             commitment_revision=commitment_revision+1,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.group_id AND commitment_status='stop_pending';
      IF FOUND THEN
        UPDATE public.recurring_occurrences SET status='cancelled',updated_at=ts
         WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND leg_id=leg.id AND status='scheduled';
      END IF;
    ELSIF op.request_kind='update_item_amount' THEN
      rev := coalesce((op.req_params->>'term_rev')::integer,substring(op.idem_key FROM ':rev:([0-9]+):')::integer);
      UPDATE public.recurring_item_bindings b SET active_cents=v.amount_cents,price_id=i->>'priceId',updated_at=ts
        FROM public.recurring_line_terms v, pg_catalog.jsonb_array_elements(p_res->'items') i
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND v.tenant_id=b.tenant_id AND v.group_id=op.group_id AND v.line_id=b.line_id AND v.term_rev=rev
         AND b.line_id::text=i->>'lineId' AND b.item_id=i->>'itemId';
      GET DIAGNOSTICS touched=ROW_COUNT;
      IF touched=0 OR touched<>jsonb_array_length(p_res->'items') OR EXISTS (
        SELECT FROM public.recurring_item_bindings b JOIN public.recurring_line_terms v
          ON v.tenant_id=b.tenant_id AND v.line_id=b.line_id
         WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
           AND v.group_id=op.group_id AND v.term_rev=rev AND b.active_cents<>v.amount_cents
      ) THEN
        RAISE EXCEPTION 'wrong recurring revision' USING ERRCODE='22023';
      END IF;
    ELSIF op.request_kind='set_payment_method' THEN
      -- An answer without the new card's details empties the columns, so the
      -- previous card cannot stay beside the new payment method.
      SELECT * INTO card FROM private.recurring_card(p_res->'paymentMethod');
      UPDATE public.recurring_cohorts
         SET default_pm_id=op.req_params->>'pm_id',pm_brand=card.brand,pm_last4=card.last4,
             pm_exp_month=card.exp_month,pm_exp_year=card.exp_year,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.cohort_id
         AND (card.last4 IS NOT NULL OR default_pm_id IS DISTINCT FROM op.req_params->>'pm_id');
    END IF;
  ELSE
    IF (result IN ('unknown','not_performed','refused') AND p_res->>'errorCode' ~ '^[a-z][a-z0-9_]{0,63}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid recurring result' USING ERRCODE='22023';
    END IF;
    uncertain := op.unknown_out OR result='unknown';
    IF result='refused' AND NOT uncertain AND op.request_kind='create_subscription' AND leg.sub_id IS NULL THEN
      new_status := 'refused';
      UPDATE public.recurring_groups
         SET commitment_status='not_started',ended_at=ts,commitment_revision=commitment_revision+1,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.group_id AND commitment_status='pending';
      IF FOUND THEN
        UPDATE public.recurring_occurrences SET status='not_started',updated_at=ts
         WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND leg_id=leg.id AND status='scheduled';
      END IF;
    ELSIF cohort.ctrl_state<>'managed' THEN
      reason := 'binding_disconnected';
    ELSIF result='refused' AND NOT uncertain THEN
      new_status := 'refused';
    ELSIF op.attempts>=op.max_attempts OR ts+interval '2 minutes'>=op.send_deadline THEN
      reason := CASE WHEN uncertain THEN 'outcome_unknown' ELSE 'dead_letter' END;
    ELSE
      new_status := 'retry_wait';
    END IF;
    IF reason IS NOT NULL THEN
      new_status := CASE WHEN reason='dead_letter' THEN reason ELSE 'parked' END;
    END IF;
  END IF;
  UPDATE public.recurring_provider_ops
     SET status=new_status,lease_at=NULL,unknown_out=uncertain,updated_at=ts,
         park_reason=reason,parked_at=CASE WHEN reason IS NOT NULL THEN ts END,
         next_at=CASE WHEN new_status='retry_wait' THEN ts+make_interval(secs=>least(3600,30*power(2,least(attempts-1,7)))) ELSE next_at END,
         obj_id=CASE WHEN new_status='linked' THEN obj END,
         res_payload=CASE WHEN op.request_kind='cancel_subscription' THEN coalesce(op.res_payload,'{}'::jsonb) ELSE payload END,
         last_error=CASE WHEN new_status<>'linked' THEN p_res->>'errorCode' END
   WHERE tenant_id=p_tenant_id AND id=p_op;
  RETURN payload || jsonb_build_object('outcome',new_status,'op_id',p_op,'status',new_status);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_invoice(p_tenant_id uuid, p_event uuid, p_attempt integer, p_payments jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ev jsonb;
  v_obj jsonb;
  v_kind text;
  v_effect text;
  v_status text;
  v_leg uuid;
  g record;
  c record;
  leg record;
  inv record;
  occ record;
  v_account text;
  v_live boolean;
  v_at timestamptz;
  v_invoice text;
  v_reason text;
  v_due bigint;
  v_paid bigint;
  v_paid_at timestamptz;
  v_currency text;
  v_ps timestamptz;
  v_pe timestamptz;
  v_effect_id uuid;
  v_occ uuid;
  v_tz text;
  v_date date;
  v_epoch uuid;
  v_rev integer;
  v_expected bigint;
  v_op uuid;
  v_key text;
  v_case uuid;
  v_pi text;
  v_giver jsonb;
  v_giver_holds jsonb;
  v_lines jsonb;
  v_lines_total bigint;
  v_terms_map jsonb;
  v_item_map jsonb;
  v_item_total numeric;
  v_fee_cover jsonb;
  v_raised timestamptz;
  v_mismatch text;
  v_gift jsonb;
  v_next text;
  v_outcome text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_outcome := 'recorded';

  v_ev := private.recurring_event_open(p_tenant_id, p_event, p_attempt);
  IF v_ev ? 'replayed' THEN
    RETURN v_ev;
  END IF;

  v_kind := CASE v_ev ->> 'event_type'
    WHEN 'invoice.created' THEN 'created'
    WHEN 'invoice.finalized' THEN 'finalized'
    WHEN 'invoice.paid' THEN 'paid'
    WHEN 'invoice.payment_failed' THEN 'payment_failed'
    WHEN 'invoice.voided' THEN 'voided'
  END;
  IF v_kind IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'ignored_type'));
  END IF;

  v_obj := v_ev -> 'object';
  v_account := v_ev ->> 'account';
  v_live := (v_ev ->> 'livemode')::boolean;
  v_at := (v_ev ->> 'created_at')::timestamptz;

  IF ((v_obj ->> 'object') = 'invoice'
      AND (v_obj ->> 'id') ~ '^in_[A-Za-z0-9]+$'
      AND pg_catalog.jsonb_typeof(v_obj -> 'amount_due') = 'number'
      AND (v_obj ->> 'amount_due') ~ '^(0|[1-9][0-9]{0,17})$'
      AND pg_catalog.jsonb_typeof(v_obj -> 'amount_paid') = 'number'
      AND (v_obj ->> 'amount_paid') ~ '^(0|[1-9][0-9]{0,17})$'
      AND (v_obj ->> 'currency') ~ '^[a-z]{3}$'
      AND (v_obj -> 'livemode') = pg_catalog.to_jsonb(v_live)) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s invoice is not an invoice of this mode with integer amounts and a currency.';
  END IF;

  v_invoice := v_obj ->> 'id';
  v_due := (v_obj ->> 'amount_due')::bigint;
  v_paid := (v_obj ->> 'amount_paid')::bigint;
  v_currency := v_obj ->> 'currency';
  v_reason := v_obj ->> 'billing_reason';
  v_ps := CASE WHEN (v_obj #>> '{lines,data,0,period,start}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{lines,data,0,period,start}')::double precision) END;
  v_pe := CASE WHEN (v_obj #>> '{lines,data,0,period,end}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{lines,data,0,period,end}')::double precision) END;
  v_raised := COALESCE(v_ps,
    CASE WHEN (v_obj ->> 'created') ~ '^[0-9]{1,11}$'
         THEN pg_catalog.to_timestamp((v_obj ->> 'created')::double precision) END,
    v_at);

  v_leg := private.recurring_leg(p_tenant_id, v_account, v_live,
    v_obj #>> '{parent,subscription_details,subscription}');
  IF v_leg IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'not_recurring', 'invoice_id', v_invoice));
  END IF;

  SELECT x.id, x.commitment_status, x.donor_id, x.currency, x.needs_proof, x.cover_fees, x.legal_entity_id
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.id = (
       SELECT y.group_id
         FROM public.recurring_cohorts AS y
         JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
        WHERE z.tenant_id = p_tenant_id
          AND z.id = v_leg)
     FOR NO KEY UPDATE;

  SELECT y.id, y.binding_id
    INTO STRICT c
    FROM public.recurring_cohorts AS y
    JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE OF y;

  SELECT z.last_event_at, z.period_start, z.period_end, z.p_status, z.is_current
    INTO STRICT leg
    FROM public.recurring_execution_legs AS z
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE;

  v_effect := CASE WHEN v_kind = 'paid' AND v_due = 0 THEN 'zero_due' ELSE v_kind END;
  v_status := CASE v_effect
    WHEN 'created' THEN 'draft'
    WHEN 'finalized' THEN 'open'
    WHEN 'payment_failed' THEN 'payment_failed'
    WHEN 'paid' THEN 'paid'
    WHEN 'voided' THEN 'void'
    ELSE 'zero_due'
  END;

  SELECT x.id, x.invoice_status, x.occurrence_id, x.pi_id, x.donation_id
    INTO inv
    FROM public.recurring_invoices AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.provider_account_id = v_account
     AND x.livemode = v_live
     AND x.invoice_id = v_invoice
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.recurring_invoices
      (tenant_id, group_id, leg_id, provider_account_id, livemode, invoice_id, reason,
       period_start, period_end, due_cents, paid_cents, currency, invoice_status)
    VALUES
      (p_tenant_id, g.id, v_leg, v_account, v_live, v_invoice, v_reason,
       v_ps, v_pe, v_due, v_paid, v_currency, v_status)
    ON CONFLICT (provider_account_id, livemode, invoice_id) DO NOTHING;

    SELECT x.id, x.invoice_status, x.occurrence_id, x.pi_id, x.donation_id
      INTO STRICT inv
      FROM public.recurring_invoices AS x
     WHERE x.tenant_id = p_tenant_id
       AND x.provider_account_id = v_account
       AND x.livemode = v_live
       AND x.invoice_id = v_invoice
       FOR NO KEY UPDATE;
  ELSIF (CASE v_status WHEN 'draft' THEN 1 WHEN 'open' THEN 2 WHEN 'payment_failed' THEN 3 ELSE 4 END)
        > (CASE inv.invoice_status WHEN 'draft' THEN 1 WHEN 'open' THEN 2 WHEN 'payment_failed' THEN 3 ELSE 4 END) THEN
    UPDATE public.recurring_invoices AS x
       SET invoice_status = v_status,
           due_cents = v_due,
           paid_cents = v_paid,
           reason = COALESCE(x.reason, v_reason),
           period_start = COALESCE(x.period_start, v_ps),
           period_end = COALESCE(x.period_end, v_pe),
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;
  END IF;

  INSERT INTO public.recurring_invoice_effects
    (tenant_id, inv_row_id, event_id, provider_account_id, livemode, invoice_id, effect_kind, amount_cents, provider_at)
  VALUES
    (p_tenant_id, inv.id, p_event, v_account, v_live, v_invoice, v_effect,
     CASE WHEN v_effect = 'paid' THEN v_paid ELSE v_due END, v_at)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_effect_id;

  IF v_effect_id IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'already_recorded', 'group_id', g.id, 'occurrence_id', inv.occurrence_id,
      'donation_id', inv.donation_id));
  END IF;

  IF inv.occurrence_id IS NULL AND v_due > 0
     AND v_reason IN ('subscription_create', 'subscription_cycle') THEN
    IF v_reason = 'subscription_create' THEN
      SELECT o.id
        INTO v_occ
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.period_start IS NULL
       ORDER BY o.occ_num
       LIMIT 1
         FOR NO KEY UPDATE;
      IF v_occ IS NOT NULL AND v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
        UPDATE public.recurring_occurrences AS o
           SET period_start = v_ps,
               period_end = v_pe,
               updated_at = pg_catalog.clock_timestamp()
         WHERE o.tenant_id = p_tenant_id
           AND o.id = v_occ;
      END IF;
    ELSIF v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
      SELECT o.id
        INTO v_occ
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.period_start = v_ps
         AND o.period_end = v_pe
         FOR NO KEY UPDATE;
    END IF;

    IF v_occ IS NULL THEN
      SELECT e.giving_tz
        INTO v_tz
        FROM public.recurring_schedule_epochs AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.cohort_id = c.id
       ORDER BY e.epoch_num DESC
       LIMIT 1;
      v_date := (COALESCE(v_ps, v_at) AT TIME ZONE COALESCE(v_tz, 'UTC'))::date;

      SELECT e.id
        INTO v_epoch
        FROM public.recurring_schedule_epochs AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.cohort_id = c.id
       ORDER BY (e.effective_date <= v_date) DESC, e.effective_date DESC, e.epoch_num DESC
       LIMIT 1;

      SELECT COALESCE(
               pg_catalog.max(t.term_rev) FILTER (WHERE t.effective_date <= v_date AND t.created_at <= v_raised),
               pg_catalog.min(t.term_rev))
        INTO v_rev
        FROM public.recurring_line_terms AS t
       WHERE t.tenant_id = p_tenant_id
         AND t.group_id = g.id
         AND NOT EXISTS (
           SELECT FROM public.recurring_provider_ops AS op
            WHERE op.tenant_id = p_tenant_id AND op.cohort_id = c.id AND op.group_id = g.id
              AND op.request_kind = 'update_item_amount' AND op.req_params ->> 'term_rev' = t.term_rev::text
              AND (op.status <> 'linked' OR op.unknown_out OR op.updated_at > v_raised));

      SELECT pg_catalog.sum(x.amount_cents)
        INTO v_expected
        FROM (
          SELECT DISTINCT ON (t.line_id) t.amount_cents
            FROM public.recurring_line_terms AS t
           WHERE t.tenant_id = p_tenant_id
             AND t.group_id = g.id
             AND t.term_rev <= v_rev
           ORDER BY t.line_id, t.term_rev DESC
        ) AS x;

      IF v_epoch IS NULL OR v_rev IS NULL OR v_expected IS NULL THEN
        RAISE EXCEPTION 'monthly_gift_terms_missing'
          USING ERRCODE = '22023', DETAIL = 'The monthly gift has no schedule epoch or term revision.';
      END IF;

      INSERT INTO public.recurring_occurrences
        (tenant_id, cohort_id, leg_id, epoch_id, term_rev, occ_num, scheduled_date,
         period_start, period_end, expected_cents, status)
      SELECT p_tenant_id, c.id, v_leg, v_epoch, v_rev, COALESCE(pg_catalog.max(o.occ_num), 0) + 1, v_date,
             v_ps, v_pe, v_expected, 'invoiced'
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_occ;

      IF v_occ IS NULL THEN
        SELECT o.id
          INTO STRICT v_occ
          FROM public.recurring_occurrences AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.leg_id = v_leg
           AND o.period_start = v_ps
           AND o.period_end = v_pe;
      END IF;
    END IF;

    UPDATE public.recurring_occurrences AS o
       SET status = 'invoiced',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = v_occ
       AND o.status = 'scheduled';

    SELECT o.term_rev
      INTO v_rev
      FROM public.recurring_occurrences AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.id = v_occ;

    UPDATE public.recurring_invoices AS x
       SET occurrence_id = v_occ,
           term_rev = v_rev,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;
    inv.occurrence_id := v_occ;
  END IF;

  v_key := pg_catalog.format('inv:%s:%s:%s:disable_auto_advance', v_account, v_live::text, v_invoice);

  IF v_effect = 'payment_failed' THEN
    UPDATE public.recurring_occurrences AS o
       SET status = 'failed',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND o.status IN ('scheduled', 'invoiced');

    IF v_due > 0
       AND v_reason IS DISTINCT FROM 'subscription_create'
       AND inv.invoice_status NOT IN ('paid', 'void', 'zero_due', 'reconciliation_needed') THEN
      INSERT INTO public.recurring_provider_ops
        (tenant_id, group_id, cohort_id, cohort_seq, binding_id, provider_account_id, livemode,
         request_kind, idem_key, req_params, req_digest, status, attempts, max_attempts, next_at, unknown_out)
      SELECT p_tenant_id, g.id, c.id, COALESCE(pg_catalog.max(o.cohort_seq), 0) + 1, c.binding_id, v_account, v_live,
             'disable_invoice_auto_advance', v_key,
             pg_catalog.jsonb_build_object('invoice_id', v_invoice),
             pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               pg_catalog.jsonb_build_object('invoice_id', v_invoice)::text, 'UTF8')), 'hex'),
             'queued', 0, 8, pg_catalog.clock_timestamp(), false
        FROM public.recurring_provider_ops AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.cohort_id = c.id
      ON CONFLICT (tenant_id, idem_key) DO NOTHING
      RETURNING id INTO v_op;

      IF v_op IS NULL THEN
        SELECT o.id
          INTO STRICT v_op
          FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.idem_key = v_key;
      END IF;
    END IF;
  ELSIF v_effect = 'voided' THEN
    UPDATE public.recurring_occurrences AS o
       SET status = CASE WHEN v_reason = 'subscription_create' THEN 'not_started' ELSE 'cancelled' END,
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND o.status IN ('scheduled', 'invoiced', 'failed');
  ELSIF v_effect = 'paid' THEN
    v_paid_at := CASE
      WHEN (v_obj #>> '{status_transitions,paid_at}') ~ '^[0-9]{1,11}$' THEN
        LEAST(v_at, pg_catalog.to_timestamp((v_obj #>> '{status_transitions,paid_at}')::double precision))
      ELSE v_at
    END;

    SELECT CASE pg_catalog.jsonb_typeof(x.value #> '{payment,payment_intent}')
             WHEN 'string' THEN x.value #>> '{payment,payment_intent}'
             WHEN 'object' THEN x.value #>> '{payment,payment_intent,id}'
           END
      INTO v_pi
      FROM pg_catalog.jsonb_array_elements(
             CASE WHEN (p_payments ->> 'id') = v_invoice
                   AND pg_catalog.jsonb_typeof(p_payments #> '{payments,data}') = 'array'
                  THEN p_payments #> '{payments,data}'
                  ELSE '[]'::jsonb END) AS x
     WHERE (x.value ->> 'status') = 'paid'
       AND (x.value #>> '{payment,type}') = 'payment_intent'
     LIMIT 1;

    IF (v_pi ~ '^pi_[A-Za-z0-9]+$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invoice_payment_missing'
        USING ERRCODE = '22023',
              DETAIL = 'A paid invoice is applied with its payments, read from the provider, naming its PaymentIntent.';
    END IF;

    UPDATE public.recurring_invoices AS x
       SET pi_id = v_pi,
           paid_cents = v_paid,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;

    IF leg.is_current THEN
      PERFORM private.record_recurring_card(p_tenant_id, c.id, p_event, v_paid_at, p_payments -> 'payment_method', true);
    END IF;

    IF g.donor_id IS NULL THEN
      v_giver := private.recurring_giver(p_tenant_id, g.id, v_obj ->> 'customer');
      g.donor_id := (v_giver ->> 'donor_id')::uuid;
      g.needs_proof := (v_giver ->> 'needs_proof')::boolean;
      v_giver_holds := v_giver -> 'holds';
    ELSE
      -- Before adoption the case's event holds the evidence. After adoption
      -- only an unresolved gift hold carries forward, once per reason.
      WITH "pending"(reason, details) AS (
        SELECT h.reason, h.details
          FROM public.staged_gift_holds AS h
          JOIN public.recurring_invoices AS i
            ON i.tenant_id = h.tenant_id AND i.donation_id = h.donation_id
         WHERE h.tenant_id = p_tenant_id AND i.group_id = g.id
           AND h.resolved_at IS NULL
        UNION ALL
        SELECT h.value ->> 'reason', h.value -> 'details'
          FROM public.recurring_invoice_cases AS k
          JOIN public.recurring_invoices AS i
            ON i.tenant_id = k.tenant_id AND i.id = k.inv_row_id
          JOIN public.stripe_connect_events AS e
            ON e.tenant_id = k.tenant_id AND e.id = k.event_id
         CROSS JOIN pg_catalog.jsonb_array_elements(e.processing_outcome -> 'giver_holds') AS h
         WHERE k.tenant_id = p_tenant_id AND i.group_id = g.id
           AND k.resolved_at IS NULL
      ), "giver_holds" AS (
        SELECT DISTINCT ON (p.reason) p.reason, p.details
          FROM "pending" AS p
         WHERE p.reason IN ('name_mismatch', 'possible_duplicate')
           AND p.details ->> 'donor_id' = g.donor_id::text
           AND (g.needs_proof OR p.details ->> 'needs_proof' IS DISTINCT FROM 'true')
         ORDER BY p.reason, p.details
      )
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(h) ORDER BY h.reason)
        INTO v_giver_holds
        FROM "giver_holds" AS h;
    END IF;

    -- Resolving one gift does not prove the identity behind the commitment.
    IF g.needs_proof AND COALESCE(v_giver_holds, '[]'::jsonb) = '[]'::jsonb THEN
      v_giver_holds := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', CASE WHEN EXISTS (
          SELECT 1
            FROM public.recurring_intake_contacts AS k
            JOIN public.donors AS d ON d.tenant_id = k.tenant_id AND d.id = g.donor_id
           WHERE k.tenant_id = p_tenant_id AND k.group_id = g.id
             AND private.money_entered_name(k.first_name, k.last_name) IS DISTINCT FROM private.money_norm(d.name)
        ) THEN 'name_mismatch' ELSE 'possible_duplicate' END,
        'details', pg_catalog.jsonb_build_object('donor_id', g.donor_id, 'needs_proof', true)));
    END IF;

    SELECT o.term_rev, o.expected_cents, o.period_start, o.period_end
      INTO occ
      FROM public.recurring_occurrences AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id;

    IF occ.term_rev IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'line_id', x.line_id, 'fund_id', x.fund_id, 'missionary_id', x.missionary_id,
               'is_fee_cover', x.is_fee_cover, 'amount', x.amount_cents) ORDER BY x.line_num),
             pg_catalog.sum(x.amount_cents),
             pg_catalog.jsonb_object_agg(x.line_id::text, x.amount_cents)
        INTO v_lines, v_lines_total, v_terms_map
        FROM (
          SELECT DISTINCT ON (t.line_id) t.line_id, t.fund_id, t.missionary_id, t.is_fee_cover, t.amount_cents, r.line_num
            FROM public.recurring_line_terms AS t
            JOIN public.recurring_lines AS r ON r.tenant_id = t.tenant_id AND r.id = t.line_id
           WHERE t.tenant_id = p_tenant_id
             AND t.group_id = g.id
             AND t.term_rev <= occ.term_rev
           ORDER BY t.line_id, t.term_rev DESC
        ) AS x;
    END IF;

    IF pg_catalog.jsonb_typeof(v_obj #> '{lines,data}') = 'array'
       AND (v_obj #> '{lines,has_more}') = 'false'::jsonb THEN
      SELECT pg_catalog.jsonb_object_agg(b.line_id::text, x.value -> 'amount'),
             pg_catalog.sum((x.value ->> 'amount')::numeric)
        INTO v_item_map, v_item_total
        FROM pg_catalog.jsonb_array_elements(v_obj #> '{lines,data}') AS x
        JOIN public.recurring_item_bindings AS b
          ON b.tenant_id = p_tenant_id
         AND b.leg_id = v_leg
         AND b.item_id = x.value #>> '{parent,subscription_item_details,subscription_item}'
       WHERE x.value ->> 'currency' = v_currency
         AND pg_catalog.jsonb_typeof(x.value -> 'amount') = 'number'
         AND x.value ->> 'amount' ~ '^(0|[1-9][0-9]{0,17})$'
         AND (NOT g.cover_fees OR
              COALESCE(x.value #> '{parent,subscription_item_details,proration}', 'false'::jsonb) = 'false'::jsonb)
      HAVING pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_obj #> '{lines,data}');
    END IF;

    -- Bind the fee to this paid event and its frozen revision. Current item
    -- prices can already belong to a later month when staff see the case.
    IF g.cover_fees AND v_currency = pg_catalog.lower(g.currency)
       AND v_item_total = v_paid AND v_due = v_paid THEN
      SELECT pg_catalog.jsonb_build_object(
               'line_id', l.id, 'fund_id', l.fund_id, 'amount_cents', t.value -> 'amount')
        INTO v_fee_cover
        FROM pg_catalog.jsonb_array_elements(v_lines) AS t
        JOIN public.recurring_lines AS l
          ON l.tenant_id = p_tenant_id AND l.group_id = g.id AND l.legal_entity_id = g.legal_entity_id
         AND l.id = (t.value ->> 'line_id')::uuid AND l.is_fee_cover
         AND l.fund_id = (t.value ->> 'fund_id')::uuid
        JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
         AND f.legal_entity_id = g.legal_entity_id AND f.is_reserved_fee_cover AND f.currency = v_currency
       WHERE t.value -> 'is_fee_cover' = 'true'::jsonb
         AND t.value -> 'missionary_id' = 'null'::jsonb
         AND t.value -> 'amount' = v_item_map -> l.id::text
         AND (t.value ->> 'amount')::bigint < v_paid;
    END IF;

    IF v_reason NOT IN ('subscription_create', 'subscription_cycle') OR v_reason IS NULL
       OR inv.occurrence_id IS NULL THEN
      v_mismatch := 'unexpected_period';
    ELSIF v_paid <> occ.expected_cents
       OR (g.cover_fees AND v_fee_cover IS NULL)
       OR v_lines_total IS DISTINCT FROM v_paid
       OR v_currency <> pg_catalog.lower(g.currency)
       OR v_item_map IS DISTINCT FROM v_terms_map THEN
      v_mismatch := 'amount_mismatch';
    END IF;

    IF v_mismatch IS NOT NULL THEN
      -- Close takes FOR UPDATE in fund order. Keep the transition from
      -- payable to collected under the same locks until the case commits.
      PERFORM f.id
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id AND f.legal_entity_id = g.legal_entity_id
         AND EXISTS (
           SELECT FROM public.recurring_lines AS r
            WHERE r.tenant_id = p_tenant_id AND r.group_id = g.id
              AND r.fund_id = f.id AND NOT r.is_fee_cover
         )
       ORDER BY f.id FOR SHARE OF f;

      v_case := private.recurring_case(p_tenant_id, inv.id, p_event, v_mismatch, occ.expected_cents, v_paid, v_currency);
      UPDATE public.recurring_invoices AS x
         SET invoice_status = 'reconciliation_needed',
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = inv.id;
      v_outcome := 'reconciliation';
    ELSE
      v_gift := private.recurring_gift(p_tenant_id, g.id, v_lines, v_paid, v_currency, v_pi, g.donor_id,
        v_ev ->> 'stripe_event_id', v_giver_holds);

      UPDATE public.recurring_invoices AS x
         SET donation_id = (v_gift ->> 'donation_id')::uuid,
             invoice_status = 'paid',
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = inv.id;

      UPDATE public.recurring_occurrences AS o
         SET status = 'paid',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.id = inv.occurrence_id;

      IF EXISTS (
        SELECT 1
          FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.idem_key = v_key
           AND o.cohort_id = c.id
           AND o.request_kind = 'disable_invoice_auto_advance'
           AND o.status = 'linked' AND NOT o.unknown_out
           AND o.obj_id = v_invoice
           AND o.updated_at < v_paid_at
      ) THEN
        v_case := private.recurring_case(p_tenant_id, inv.id, p_event, 'retry_fired_anyway',
          occ.expected_cents, v_paid, v_currency);
      END IF;
      v_outcome := 'applied';
    END IF;

    -- A report can omit billing dates and leave an expired period on the leg.
    -- Record the money, but only a period still current or later can clear debt.
    v_next := g.commitment_status;
    IF g.commitment_status IN ('pending', 'past_due') AND leg.is_current THEN
      IF g.commitment_status = 'pending' AND leg.p_status IS DISTINCT FROM 'past_due' THEN
        v_next := 'active';
      ELSIF v_paid > 0 AND occ.period_start < occ.period_end
         AND (leg.last_event_at IS NULL OR
              (v_paid_at > leg.last_event_at AND occ.period_end > leg.last_event_at))
         AND (leg.period_start IS NULL OR occ.period_start >= leg.period_start)
         AND (leg.period_end IS NULL OR occ.period_end >= leg.period_end)
         AND NOT EXISTS (
           SELECT 1 FROM public.recurring_invoices AS debt
            WHERE debt.tenant_id = p_tenant_id AND debt.leg_id = v_leg
              AND debt.invoice_status = 'payment_failed'
              AND (debt.period_start IS NULL OR debt.period_start >= occ.period_start)
         ) THEN
        v_next := 'active';
      ELSE
        v_next := 'past_due';
      END IF;
    END IF;
    IF v_next <> g.commitment_status THEN
      UPDATE public.recurring_groups AS x
         SET commitment_status = v_next,
             commitment_revision = x.commitment_revision + 1,
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = g.id;
    END IF;
  END IF;

  RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'group_id', g.id,
    'occurrence_id', inv.occurrence_id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id',
    'case_id', v_case,
    'disable_op_id', v_op,
    'fee_cover', v_fee_cover,
    'giver_holds', v_giver_holds
  ));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_subscription_state(p_tenant_id uuid, p_event uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ev jsonb;
  v_obj jsonb;
  v_leg uuid;
  g record;
  l record;
  v_at timestamptz;
  v_state text;
  v_terminal boolean;
  v_task uuid;
  v_next text;
  v_ended text;
  v_ps timestamptz;
  v_pe timestamptz;
  v_cohort uuid;
  v_outcome text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_ev := private.recurring_event_open(p_tenant_id, p_event, p_attempt);
  IF v_ev ? 'replayed' THEN
    RETURN v_ev;
  END IF;

  IF (v_ev ->> 'event_type') IN ('payment_method.updated', 'payment_method.automatically_updated') THEN
    v_obj := v_ev -> 'object';
    IF ((v_obj ->> 'object') = 'payment_method' AND (v_obj ->> 'id') <> '') IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_event_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'The stored event''s object is not a payment method with an id.';
    END IF;

    v_outcome := 'not_recurring';
    FOR v_cohort IN
      SELECT y.id
        FROM public.recurring_cohorts AS y
       WHERE y.tenant_id = p_tenant_id
         AND y.provider_account_id = v_ev ->> 'account'
         AND y.livemode = (v_ev ->> 'livemode')::boolean
         AND y.default_pm_id = v_obj ->> 'id'
       ORDER BY y.id
         FOR NO KEY UPDATE OF y
    LOOP
      IF private.record_recurring_card(p_tenant_id, v_cohort, p_event, (v_ev ->> 'created_at')::timestamptz, v_obj, false) THEN
        v_outcome := 'applied';
      ELSIF v_outcome = 'not_recurring' THEN
        v_outcome := 'unchanged';
      END IF;
    END LOOP;

    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', v_outcome));
  END IF;

  IF (v_ev ->> 'event_type') NOT IN ('customer.subscription.updated', 'customer.subscription.deleted') THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'ignored_type'));
  END IF;

  v_obj := v_ev -> 'object';
  v_at := (v_ev ->> 'created_at')::timestamptz;

  IF ((v_obj ->> 'object') = 'subscription'
      AND (v_obj ->> 'id') ~ '^sub_[A-Za-z0-9]+$'
      AND (v_obj ->> 'status') IN ('incomplete', 'incomplete_expired', 'trialing', 'active',
                                   'past_due', 'canceled', 'unpaid', 'paused')) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s subscription has no id or no known status.';
  END IF;

  v_state := CASE WHEN (v_ev ->> 'event_type') = 'customer.subscription.deleted' THEN 'canceled'
                  ELSE v_obj ->> 'status' END;
  v_terminal := v_state IN ('canceled', 'unpaid', 'incomplete_expired');

  v_leg := private.recurring_leg(p_tenant_id, v_ev ->> 'account', (v_ev ->> 'livemode')::boolean, v_obj ->> 'id');
  IF v_leg IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'not_recurring'));
  END IF;

  SELECT x.id, x.commitment_status, x.cancel_kind
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.id = (
       SELECT y.group_id
         FROM public.recurring_cohorts AS y
         JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
        WHERE z.tenant_id = p_tenant_id
          AND z.id = v_leg)
     FOR NO KEY UPDATE;

  PERFORM 1
     FROM public.recurring_cohorts AS y
     JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
    WHERE z.tenant_id = p_tenant_id
      AND z.id = v_leg
      FOR NO KEY UPDATE OF y;

  SELECT z.id, z.p_status, z.last_event_at, z.period_start, z.period_end
    INTO STRICT l
    FROM public.recurring_execution_legs AS z
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE;

  IF l.last_event_at > v_at
     OR (l.p_status IN ('canceled', 'unpaid', 'incomplete_expired') AND NOT v_terminal) THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'stale', 'group_id', g.id, 'status', g.commitment_status, 'p_status', l.p_status));
  END IF;

  v_ps := CASE WHEN (v_obj #>> '{items,data,0,current_period_start}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{items,data,0,current_period_start}')::double precision) END;
  v_pe := CASE WHEN (v_obj #>> '{items,data,0,current_period_end}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{items,data,0,current_period_end}')::double precision) END;

  -- Provider timestamps have second precision. Delivery order cannot settle
  -- conflicting snapshots. A terminal report still ends a live subscription.
  IF l.last_event_at = v_at
     AND (l.p_status IS DISTINCT FROM v_state OR l.period_start <> v_ps OR l.period_end <> v_pe)
     AND (NOT v_terminal OR l.p_status IN ('canceled', 'unpaid', 'incomplete_expired')) THEN
    INSERT INTO public.mission_control_tasks
      (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
    VALUES (p_tenant_id, 'Check conflicting monthly gift updates',
      pg_catalog.format(
        'Stripe reported conflicting updates for subscription %s on account %s in the same second. The stored status is %s and the new report says %s. Verify the current status and billing period in Stripe.',
        v_obj ->> 'id', v_ev ->> 'account', l.p_status, v_state),
      'open', 'high', 'payments', 'recurring_subscription_conflict', 'system')
    RETURNING id INTO v_task;

    INSERT INTO public.mission_control_task_links
      (tenant_id, task_id, record_type, record_id, relationship, metadata)
    VALUES (p_tenant_id, v_task, 'recurring_group', g.id::text, 'recurring_subscription_conflict',
      pg_catalog.jsonb_build_object('event_id', p_event, 'provider_at', v_at,
        'stored_status', l.p_status, 'reported_status', v_state,
        'stored_period_start', l.period_start, 'stored_period_end', l.period_end,
        'reported_period_start', v_ps, 'reported_period_end', v_pe));

    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'reconciliation', 'group_id', g.id, 'status', g.commitment_status, 'p_status', l.p_status));
  END IF;

  UPDATE public.recurring_execution_legs AS z
     SET p_status = v_state,
         last_event_at = v_at,
         period_start = COALESCE(v_ps, z.period_start),
         period_end = COALESCE(v_pe, z.period_end),
         updated_at = pg_catalog.clock_timestamp()
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg;

  v_next := g.commitment_status;
  IF v_state = 'active' AND g.commitment_status IN ('pending', 'past_due') THEN
    v_next := 'active';
  -- The same recovery evidence applies when the subscription report arrives last.
  ELSIF v_state = 'past_due' AND g.commitment_status = 'active' AND NOT EXISTS (
    SELECT 1
      FROM public.recurring_invoices AS i
      JOIN public.recurring_invoice_effects AS fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
       AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
      JOIN public.stripe_connect_events AS e ON e.tenant_id = fx.tenant_id AND e.id = fx.event_id
     WHERE i.tenant_id = p_tenant_id AND i.leg_id = v_leg
       AND i.occurrence_id IS NOT NULL AND i.paid_cents > 0 AND i.period_start < i.period_end
       AND (v_ps IS NULL OR i.period_start >= v_ps)
       AND i.period_end > v_at AND (v_pe IS NULL OR i.period_end >= v_pe)
       AND fx.effect_kind = 'paid' AND fx.provider_at > v_at
       AND CASE WHEN (e.raw_payload #>> '{data,object,status_transitions,paid_at}') ~ '^[0-9]{1,11}$'
                THEN pg_catalog.to_timestamp((e.raw_payload #>> '{data,object,status_transitions,paid_at}')::double precision) > v_at
                ELSE true END
       AND NOT EXISTS (
         SELECT 1 FROM public.recurring_invoices AS debt
          WHERE debt.tenant_id = p_tenant_id AND debt.leg_id = v_leg
            AND debt.invoice_status = 'payment_failed'
            AND (debt.period_start IS NULL OR debt.period_start >= i.period_start)
       )
  ) THEN
    v_next := 'past_due';
  ELSIF v_state = 'incomplete_expired' AND g.commitment_status IN ('pending', 'stop_pending') THEN
    v_next := 'not_started';
    v_ended := 'first_invoice_expired';
  -- An unpaid report records the collection state without confirming a requested stop.
  ELSIF v_state = 'canceled' OR (v_state = 'unpaid' AND g.commitment_status <> 'stop_pending') THEN
    v_ended := CASE
      WHEN g.commitment_status = 'stop_pending' AND g.cancel_kind = 'donor' THEN 'donor_cancelled'
      WHEN g.commitment_status = 'stop_pending' AND g.cancel_kind = 'staff' THEN 'staff_cancelled'
      WHEN v_state = 'unpaid' OR (v_obj #>> '{cancellation_details,reason}') = 'payment_failed' THEN 'provider_unpaid'
      ELSE 'provider_cancelled'
    END;
    v_next := CASE
      WHEN g.commitment_status = 'pending' THEN 'not_started'
      WHEN g.commitment_status IN ('active', 'past_due', 'stop_pending') THEN 'cancelled'
      ELSE g.commitment_status
    END;
  END IF;

  IF v_next <> g.commitment_status THEN
    UPDATE public.recurring_groups AS x
       SET commitment_status = v_next,
           ended_at = CASE WHEN v_next IN ('cancelled', 'not_started')
                           THEN COALESCE(x.ended_at, pg_catalog.clock_timestamp()) ELSE x.ended_at END,
           ended_reason = CASE WHEN v_next IN ('cancelled', 'not_started')
                               THEN COALESCE(x.ended_reason, v_ended) ELSE x.ended_reason END,
           cancel_kind = CASE WHEN v_next = 'cancelled' THEN COALESCE(x.cancel_kind, 'provider') ELSE x.cancel_kind END,
           commitment_revision = x.commitment_revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = g.id;

    IF v_next = 'not_started' THEN
      UPDATE public.recurring_occurrences AS o
         SET status = 'not_started',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.status IN ('scheduled', 'invoiced', 'failed');
    ELSIF v_next = 'cancelled' THEN
      UPDATE public.recurring_occurrences AS o
         SET status = 'cancelled',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.status = 'scheduled';
    END IF;
  END IF;

  RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'group_id', g.id, 'status', v_next, 'p_status', v_state));
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
