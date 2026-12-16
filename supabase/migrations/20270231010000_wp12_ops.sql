-- AL-2685 / AL-2671. Dispatch monthly card operations on the frozen
-- connected account. Superseded workers cannot report against a new lease.
-- Expand only. The old release has no monthly operations to enqueue.
-- money_due_work leaves the monthly event types to recurring_due_work.
-- EXPAND-EXCEPTION: revoke only temporary schema CREATE used to replace tenant_guard bodies. issue=AL-2685
-- Locks: CREATE TRIGGER takes SHARE ROW EXCLUSIVE on payment_account_bindings.
-- No existing rows are rewritten. Bound the wait to five seconds.
--
-- Read-only check:
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.payment_account_bindings'::regclass
--   AND tgname='park_disconnected_recurring_ops' AND tgenabled='O')
--   AND NOT has_function_privilege('authenticated','public.claim_recurring_op(uuid,integer)','EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: roll back the monthly producers, scheduler and inline dispatchers first.
-- Run rollback_20270231010000_wp12_ops.sql only before accepting commitments.
-- Once an operation exists, retain the commands and repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.park_disconnected_recurring_ops()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  UPDATE public.recurring_cohorts SET ctrl_state='control_lost', updated_at=clock_timestamp()
   WHERE tenant_id=NEW.tenant_id AND binding_id=NEW.id
     AND provider_account_id=NEW.provider_account_ref AND livemode=NEW.livemode;
  UPDATE public.recurring_provider_ops SET status='parked', parked_at=clock_timestamp(),
         park_reason='binding_disconnected', updated_at=clock_timestamp()
   WHERE tenant_id=NEW.tenant_id AND binding_id=NEW.id
     AND provider_account_id=NEW.provider_account_ref AND livemode=NEW.livemode
     AND status IN ('queued','retry_wait');
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.park_disconnected_recurring_ops() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER park_disconnected_recurring_ops AFTER UPDATE OF status ON public.payment_account_bindings
  FOR EACH ROW WHEN (NEW.status='disconnected' AND OLD.status IS DISTINCT FROM NEW.status)
  EXECUTE FUNCTION private.park_disconnected_recurring_ops();

CREATE FUNCTION public.recurring_event_types()
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
RETURN ARRAY['invoice.created','invoice.finalized','invoice.paid','invoice.payment_failed','invoice.voided',
             'customer.subscription.updated','customer.subscription.deleted']::text[];
REVOKE ALL ON FUNCTION public.recurring_event_types() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION public.recurring_event_types() TO service_role;

CREATE FUNCTION private.recurring_resend_cancel(p_tenant uuid, p_cohort uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c record;
  op public.recurring_provider_ops%ROWTYPE;
BEGIN
  SELECT x.ctrl_state, b.status AS binding_status
    INTO c
    FROM public.recurring_cohorts x
    JOIN public.payment_account_bindings b ON b.tenant_id=x.tenant_id AND b.id=x.binding_id
   WHERE x.tenant_id=p_tenant AND x.id=p_cohort
     FOR NO KEY UPDATE OF x;
  SELECT o.* INTO op FROM public.recurring_provider_ops o
   WHERE o.tenant_id=p_tenant AND o.cohort_id=p_cohort AND o.request_kind='cancel_subscription'
   ORDER BY o.cohort_seq DESC LIMIT 1
     FOR NO KEY UPDATE;
  IF op.id IS NULL OR c.ctrl_state IS DISTINCT FROM 'managed' OR c.binding_status='disconnected' THEN
    RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
  END IF;
  IF op.status IN ('dead_letter','refused','abandoned','parked') THEN
    UPDATE public.recurring_provider_ops
       SET status='queued', attempts=0, next_at=clock_timestamp(), sent_at=NULL, send_deadline=NULL,
           lease_at=NULL, parked_at=NULL, park_reason=NULL, last_error=NULL, updated_at=clock_timestamp()
     WHERE tenant_id=p_tenant AND id=op.id;
  END IF;
  RETURN op.id;
END;
$$;
REVOKE ALL ON FUNCTION private.recurring_resend_cancel(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_resend_cancel(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.recurring_require_sendable(p_tenant uuid, p_cohort uuid, p_op uuid)
RETURNS void LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (SELECT FROM public.recurring_provider_ops o
              WHERE o.tenant_id=p_tenant AND o.id=p_op
                AND o.status IN ('dead_letter','refused','abandoned','parked'))
     OR EXISTS (SELECT FROM public.recurring_provider_ops o
                 WHERE o.tenant_id=p_tenant AND o.cohort_id=p_cohort
                   AND o.request_kind<>'disable_invoice_auto_advance'
                   AND o.cohort_seq<COALESCE((SELECT x.cohort_seq FROM public.recurring_provider_ops x
                                               WHERE x.tenant_id=p_tenant AND x.id=p_op), o.cohort_seq+1)
                   AND (o.status='parked'
                        OR (o.unknown_out AND o.status IN ('dead_letter','refused','abandoned')))) THEN
    RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE='55000';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION private.recurring_require_sendable(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_require_sendable(uuid, uuid, uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.claim_recurring_op(p_tenant_id uuid, p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  op public.recurring_provider_ops%ROWTYPE;
  ctx record;
  tenant_status text;
  leg public.recurring_execution_legs%ROWTYPE;
  request jsonb;
  items jsonb;
  rev integer;
  ts timestamptz;
  expiry timestamptz;
  unknown_result boolean;
  terminal text;
  supersedes boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF (p_lease BETWEEN 5 AND 900) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid lease' USING ERRCODE='22023';
  END IF;

  tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT b.status AS binding_status, c.ctrl_state, c.customer_id, g.currency,
         g.status AS group_status, a.recurring_product_id
    INTO ctx
    FROM public.recurring_provider_ops o
    JOIN public.recurring_cohorts c ON c.tenant_id=o.tenant_id AND c.id=o.cohort_id
      AND (c.group_id,c.binding_id,c.provider_account_id,c.livemode)=(o.group_id,o.binding_id,o.provider_account_id,o.livemode)
    JOIN public.recurring_groups g ON g.tenant_id=o.tenant_id AND g.id=o.group_id
      AND (g.binding_id,g.provider_account_id,g.livemode)=(o.binding_id,o.provider_account_id,o.livemode)
    JOIN public.payment_account_bindings b ON b.tenant_id=o.tenant_id AND b.id=o.binding_id
      AND (b.provider_account_ref,b.livemode)=(o.provider_account_id,o.livemode)
    JOIN public.payment_provider_accounts a ON a.tenant_id=o.tenant_id
      AND (a.provider_account_id,a.livemode)=(o.provider_account_id,o.livemode)
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND NOT o.livemode
   FOR SHARE OF b FOR NO KEY UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid recurring anchor' USING ERRCODE='42501';
  END IF;

  SELECT * INTO STRICT op FROM public.recurring_provider_ops
   WHERE tenant_id=p_tenant_id AND id=p_op FOR NO KEY UPDATE;
  ts := clock_timestamp();
  IF op.status='linked' THEN
    RETURN op.res_payload || jsonb_build_object('outcome','already_linked','op_id',op.id,'status','linked');
  END IF;
  IF NOT ((op.status IN ('queued','retry_wait') AND op.next_at<=ts)
       OR (op.status='sending' AND op.lease_at<=ts AND op.next_at<=ts)) THEN
    RETURN jsonb_build_object('outcome','not_due','op_id',p_op);
  END IF;

  expiry := ts + make_interval(secs=>p_lease);
  unknown_result := op.unknown_out OR op.status='sending';
  IF ctx.ctrl_state<>'managed' OR ctx.binding_status='disconnected' THEN
    terminal := 'binding_disconnected';
  ELSIF op.attempts>=op.max_attempts OR expiry>=op.send_deadline THEN
    terminal := CASE WHEN unknown_result THEN 'outcome_unknown' ELSE 'dead_letter' END;
  END IF;
  IF terminal IS NOT NULL THEN
    UPDATE public.recurring_provider_ops
       SET status=CASE WHEN terminal='dead_letter' THEN terminal ELSE 'parked' END,
           park_reason=terminal, parked_at=ts, lease_at=NULL, unknown_out=unknown_result, updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op RETURNING * INTO op;
    RETURN jsonb_build_object('outcome',op.status,'op_id',op.id,'status',op.status);
  END IF;

  IF (tenant_status<>'active' OR ctx.binding_status<>'active')
     AND NOT (op.request_kind IN ('cancel_subscription','disable_invoice_auto_advance')
              AND tenant_status IN ('active','suspended') AND ctx.binding_status IN ('active','restricted')) THEN
    UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','inactive','op_id',p_op);
  END IF;
  supersedes := op.request_kind='cancel_subscription' AND EXISTS (
    SELECT FROM public.recurring_execution_legs l
     WHERE l.tenant_id=p_tenant_id AND l.cohort_id=op.cohort_id AND l.is_current
       AND l.provider_account_id=op.provider_account_id AND l.livemode=op.livemode AND l.sub_id IS NOT NULL);
  IF op.request_kind<>'disable_invoice_auto_advance' AND EXISTS (
    SELECT FROM public.recurring_provider_ops prior
     WHERE prior.tenant_id=p_tenant_id AND prior.cohort_id=op.cohort_id
       AND prior.cohort_seq<op.cohort_seq AND prior.request_kind<>'disable_invoice_auto_advance'
       AND (prior.status IN ('queued','sending','retry_wait','parked') OR prior.unknown_out)
       AND NOT (supersedes AND prior.status<>'sending')
  ) THEN
    UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
  END IF;

  IF supersedes THEN
    UPDATE public.recurring_provider_ops SET status='abandoned',updated_at=ts
     WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND cohort_seq<op.cohort_seq
       AND request_kind IN ('update_item_amount','set_payment_method')
       AND status IN ('queued','retry_wait') AND sent_at IS NULL;
  END IF;

  SELECT * INTO STRICT leg FROM public.recurring_execution_legs
   WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND is_current
     AND provider_account_id=op.provider_account_id AND livemode=op.livemode;
  request := op.req_params;
  IF op.request_kind='create_subscription' THEN
    IF leg.sub_id IS NOT NULL OR ctx.group_status<>'pending' THEN
      UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
    END IF;
    SELECT jsonb_agg(jsonb_build_object('line_id',l.id,'amount_cents',v.amount_cents) ORDER BY l.line_num)
      INTO items FROM public.recurring_lines l
      JOIN public.recurring_line_terms v ON v.tenant_id=l.tenant_id AND v.group_id=l.group_id AND v.line_id=l.id
     WHERE l.tenant_id=p_tenant_id AND l.group_id=op.group_id AND v.version_num=1;
    request := jsonb_build_object('group_id',op.group_id,'customer_id',ctx.customer_id,
                                 'currency',lower(ctx.currency),'items',items);
  ELSIF op.request_kind='disable_invoice_auto_advance' THEN
    IF NOT EXISTS (SELECT FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant_id
         AND i.group_id=op.group_id AND i.leg_id=leg.id AND i.provider_account_id=op.provider_account_id
         AND i.livemode=op.livemode AND i.invoice_id=request->>'invoice_id') THEN
      RAISE EXCEPTION 'invoice outside recurring leg' USING ERRCODE='42501';
    END IF;
  ELSE
    IF leg.sub_id IS NULL THEN
      UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
    END IF;
    request := request || jsonb_build_object('sub_id',leg.sub_id);
    IF op.request_kind='update_item_amount' THEN
      rev := coalesce((request->>'term_rev')::integer,substring(op.idem_key FROM ':rev:([0-9]+):')::integer);
      SELECT jsonb_agg(jsonb_build_object('line_id',b.line_id,'item_id',b.item_id,'amount_cents',v.amount_cents) ORDER BY b.line_id)
        INTO items FROM public.recurring_item_bindings b
        JOIN public.recurring_line_terms v ON v.tenant_id=b.tenant_id AND v.line_id=b.line_id
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND v.group_id=op.group_id AND v.term_rev=rev AND v.amount_cents<>b.active_cents;
      request := request || jsonb_build_object('items',items,'currency',lower(ctx.currency));
    ELSIF op.request_kind='set_payment_method' THEN
      request := request || jsonb_build_object('customer_id',ctx.customer_id);
    END IF;
  END IF;

  UPDATE public.recurring_provider_ops
     SET status='sending', attempts=attempts+1, sent_at=coalesce(sent_at,ts),
         send_deadline=coalesce(send_deadline,ts+interval '23 hours'), lease_at=expiry,
         unknown_out=unknown_result, updated_at=ts
   WHERE tenant_id=p_tenant_id AND id=p_op RETURNING * INTO op;
  RETURN jsonb_build_object('outcome','claimed','op_id',p_op,'tenant_id',p_tenant_id,
    'attempt',op.attempts,'lease_at',expiry,'send_deadline',op.send_deadline,
    'request_kind',op.request_kind,'idem_key',op.idem_key,'request',request,
    'req_digest',op.req_digest,'provider_account_id',op.provider_account_id,
    'livemode',op.livemode,'recurring_product_id',ctx.recurring_product_id);
END;
$$;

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
  IF op.status='linked' AND op.attempts=p_attempt AND op.obj_id=obj THEN
    RETURN op.res_payload || jsonb_build_object('outcome','already_linked','op_id',p_op,'status','linked');
  END IF;
  IF op.status<>'sending' OR op.attempts IS DISTINCT FROM p_attempt OR (op.lease_at>ts) IS NOT TRUE THEN
    RETURN jsonb_build_object('outcome','lease_lost','op_id',p_op,'status',op.status);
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
        JOIN jsonb_array_elements(p_res->'items') i ON i->>'lineId'=l.id::text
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
    ELSIF op.request_kind='update_item_amount' THEN
      rev := coalesce((op.req_params->>'term_rev')::integer,substring(op.idem_key FROM ':rev:([0-9]+):')::integer);
      UPDATE public.recurring_item_bindings b SET active_cents=v.amount_cents,price_id=i->>'priceId',updated_at=ts
        FROM public.recurring_line_terms v, jsonb_array_elements(p_res->'items') i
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
      UPDATE public.recurring_cohorts SET default_pm_id=op.req_params->>'pm_id',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.cohort_id;
    END IF;
  ELSE
    IF (result IN ('unknown','not_performed','refused') AND p_res->>'errorCode' ~ '^[a-z][a-z0-9_]{0,63}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid recurring result' USING ERRCODE='22023';
    END IF;
    uncertain := op.unknown_out OR result='unknown';
    IF cohort.ctrl_state<>'managed' THEN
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
         obj_id=CASE WHEN new_status='linked' THEN obj END,res_payload=payload,
         last_error=CASE WHEN new_status<>'linked' THEN p_res->>'errorCode' END
   WHERE tenant_id=p_tenant_id AND id=p_op;
  RETURN payload || jsonb_build_object('outcome',new_status,'op_id',p_op,'status',new_status);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.claim_recurring_op(p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.recurring_provider_ops AS t WHERE t.id = p_op;
  IF v_tenant IS NULL THEN
    RETURN jsonb_build_object('outcome','unknown_anchor','op_id',p_op);
  END IF;
  RETURN tenant_guard.claim_recurring_op(v_tenant, p_op, p_lease);
END;
$$;

CREATE OR REPLACE FUNCTION public.record_recurring_op_result(p_op uuid, p_attempt integer, p_res jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT t.tenant_id INTO v_tenant FROM public.recurring_provider_ops AS t WHERE t.id = p_op;
  IF v_tenant IS NULL THEN
    RETURN jsonb_build_object('outcome','unknown_anchor','op_id',p_op);
  END IF;
  RETURN tenant_guard.record_recurring_op_result(v_tenant, p_op, p_attempt, p_res);
END;
$$;

CREATE OR REPLACE FUNCTION public.recurring_due_work(p_limit integer)
RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail jsonb) LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF (p_limit BETWEEN 1 AND 1000) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid recurring work limit' USING ERRCODE='22023';
  END IF;
  RETURN QUERY
  (SELECT 'recurring_op'::text,o.id,o.tenant_id,jsonb_build_object('request_kind',o.request_kind)
     FROM public.recurring_provider_ops o
    WHERE (o.status IN ('queued','retry_wait') AND o.next_at<=clock_timestamp())
       OR (o.status='sending' AND o.lease_at<=clock_timestamp() AND o.next_at<=clock_timestamp())
    ORDER BY (o.request_kind='disable_invoice_auto_advance') DESC,o.next_at,o.id LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'invoice.%' THEN 'invoice_event' ELSE 'subscription_event' END,
          e.id,e.tenant_id,jsonb_build_object('provider_account_id',e.provider_account_id,
            'invoice_id',CASE WHEN e.event_type LIKE 'invoice.%' THEN e.raw_payload#>>'{data,object,id}' END)
     FROM public.stripe_connect_events e
    WHERE e.tenant_id IS NOT NULL AND NOT e.livemode AND e.event_type = ANY (public.recurring_event_types())
      AND (e.processing_status='received'
        OR (e.processing_status='failed' AND e.next_attempt_at<=clock_timestamp())
        OR (e.processing_status='processing' AND e.lease_expires_at<=clock_timestamp()))
    ORDER BY (e.event_type='invoice.payment_failed') DESC,e.received_at,e.id LIMIT p_limit);
END;
$$;

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
BEGIN ATOMIC
  (SELECT 'dispute_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
    WHERE pg_catalog.has_function_privilege('service_role','public.claim_deferred_dispute(uuid)','EXECUTE')
      AND e.processing_status='deferred' AND e.event_type LIKE 'charge.dispute.%'
      AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
      AND (NOT coalesce(e.processing_outcome ? 'dispute_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
    ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT 'refund_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
   WHERE e.processing_status='deferred' AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
    AND pg_catalog.has_function_privilege('service_role','public.claim_deferred_refund(uuid)','EXECUTE')
    AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
    AND (NOT COALESCE(e.processing_outcome ? 'refund_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
   ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN o.request_kind='refund' THEN 'refund_operation' ELSE 'operation' END, o.id, o.tenant_id, o.request_kind
     FROM public.donation_saga_outbox AS o
    WHERE o.kind = 'provider_request'
      AND ((o.status = 'queued' AND o.next_attempt_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (o.status = 'retry_wait' AND o.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (o.status = 'sending' AND o.lease_expires_at < pg_catalog.clock_timestamp()))
      AND (
        o.attempt_count >= o.max_attempts
        OR (o.first_sent_at IS NOT NULL
            AND o.send_deadline <= pg_catalog.clock_timestamp() + INTERVAL '900 seconds')
        OR ((o.request_kind <> 'create_payment'
             OR EXISTS (
               SELECT 1
                 FROM public.tenants AS t
                WHERE t.id = o.tenant_id
                  AND t.status = 'active'
             ))
            AND EXISTS (
              SELECT 1
                FROM public.donations AS d
                JOIN public.payment_account_bindings AS b
                  ON b.tenant_id = d.tenant_id
                 AND b.id = d.payment_account_binding_id
               WHERE d.tenant_id = o.tenant_id
                 AND d.id = o.donation_id
                 AND (b.status='active' OR (o.request_kind='refund' AND b.status='restricted'))
            ))
      )
    ORDER BY o.next_attempt_at, o.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'unpaid'::TEXT, d.id, d.tenant_id, NULL::TEXT
     FROM public.donations AS d
    WHERE d.intake_format = 'line_based'
      AND d.status IN ('pending', 'failed')
      AND d.created_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days'
    ORDER BY d.created_at, d.id
    LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'v2.core.account%' THEN 'account_event' ELSE 'payment_event' END,
          e.id,
          e.tenant_id,
          CASE WHEN e.event_type LIKE 'v2.core.account%'
               THEN e.event_type || '|' || e.provider_account_id
               ELSE e.event_type END
     FROM public.stripe_connect_events AS e
    WHERE e.tenant_id IS NOT NULL
      AND NOT (NOT e.livemode AND e.event_type = ANY (public.recurring_event_types()))
      AND ((e.processing_status = 'received' AND e.received_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (e.processing_status = 'failed' AND e.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (e.processing_status = 'processing' AND e.lease_expires_at < pg_catalog.clock_timestamp()))
    ORDER BY e.received_at, e.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'auto_post'::TEXT, g.id, g.tenant_id, NULL::TEXT
     FROM public.staged_gifts AS g
     JOIN public.contribution_approval_policies AS cp
       ON cp.tenant_id = g.tenant_id
      AND cp.auto_posting_enabled
     JOIN public.donations AS d
       ON d.tenant_id = g.tenant_id
      AND d.id = g.donation_id
    WHERE NOT EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.status='open')
      AND g.intake_format = 'line_based'
      AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed')
      AND g.donor_id IS NOT NULL
      AND d.status = 'completed'
      AND (COALESCE(d.refund_amount,0)=0 OR private.preposted_refund_matches(d.tenant_id,d.id))
      AND EXISTS (
        SELECT 1
          FROM public.tenants AS t
         WHERE t.id = g.tenant_id
           AND t.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = g.tenant_id
           AND (p.staged_gift_id = g.id OR p.donation_id = g.donation_id)
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = g.tenant_id
           AND h.staged_gift_id = g.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.contribution_refund_attempts AS r
         WHERE r.tenant_id = g.tenant_id
           AND r.donation_id = g.donation_id
           AND (
             r.state = 'claimed'
             OR (
               r.state = 'finalized'
               AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled')
               AND NOT (coalesce(r.provider_outcome->>'status','') IN ('local_update_failed','succeeded')
                 AND private.preposted_attempt_matches(r.tenant_id,r.donation_id,r.provider_reference_id,r.requested_amount))
             )
           )
      )
      AND NOT (
        d.stripe_payment_intent_id IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = g.tenant_id
             AND e.processing_status NOT IN ('processed', 'ignored')
             AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode
             AND (
               e.event_type LIKE 'charge.refund%'
               OR e.event_type LIKE 'refund.%'
               OR e.event_type LIKE 'charge.dispute.%'
             )
             AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
        )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.mission_control_task_links AS l
          JOIN public.mission_control_tasks AS mt
            ON mt.id = l.task_id
           AND mt.tenant_id = l.tenant_id
         WHERE l.tenant_id = g.tenant_id
           AND l.record_type = 'donation'
           AND l.record_id = g.donation_id::TEXT
           AND mt.issue_type = 'payment_event_deferred'
           AND mt.status NOT IN ('resolved', 'closed', 'completed')
      )
      AND g.amount = (
        SELECT pg_catalog.sum(a.amount)
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = g.tenant_id
           AND a.staged_gift_id = g.id
      )
    ORDER BY g.created_at, g.id
    LIMIT p_limit)
  UNION ALL
  (SELECT w.kind, w.id, w.tenant_id, w.detail
     FROM (
       (SELECT 'account'::text AS kind, a.id, a.tenant_id, a.provider_account_id AS detail, a.reconciled_at AS sort_at
          FROM public.payment_provider_accounts a
          JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
            AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
         WHERE NOT a.livemode AND b.status IN ('pending','active','restricted')
         ORDER BY a.reconciled_at NULLS FIRST, b.id
         LIMIT p_limit)
       UNION ALL
       (SELECT 'ended_account'::text AS kind, b.id, a.tenant_id, NULL::text AS detail, s.checked_at AS sort_at
          FROM public.payment_provider_accounts a
          JOIN public.payment_account_bindings b ON b.tenant_id=a.tenant_id AND b.legal_entity_id=a.legal_entity_id
            AND b.provider_account_ref=a.provider_account_id AND b.livemode=a.livemode
          LEFT JOIN private.ended_payment_cursors s ON s.tenant_id=b.tenant_id AND s.binding_id=b.id
         WHERE NOT a.livemode AND b.status='disconnected' AND NOT coalesce(s.finished,false)
           AND pg_catalog.has_function_privilege('service_role','public.ended_payment_comparison(uuid,jsonb)','EXECUTE')
           AND ((NOT coalesce(s.access_lost,false) AND (s.lease_until IS NULL OR s.lease_until<=pg_catalog.clock_timestamp()))
             OR b.disconnected_at IS NULL OR b.disconnected_at+
             pg_catalog.make_interval(days=>(SELECT p.tail_days FROM private.ended_payment_policy p WHERE p.singleton))<=pg_catalog.clock_timestamp())
         ORDER BY s.checked_at NULLS FIRST, b.id
         LIMIT p_limit)
     ) AS w
    ORDER BY w.sort_at NULLS FIRST, w.id);
END;

COMMIT;
