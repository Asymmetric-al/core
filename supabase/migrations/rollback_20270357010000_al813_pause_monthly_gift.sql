-- Down for 20270357010000_al813_pause_monthly_gift.sql. Roll back the
-- application that calls pause_recurring_gift and resume_recurring_gift first.
-- It stops once a pause was recorded: those rows are the donor's request, so
-- keep the migration and repair forward. A check_collection operation or a
-- paused_date_paid case makes the narrower checks fail in the same way.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF EXISTS (SELECT FROM public.recurring_pause_events) THEN
    RAISE EXCEPTION 'A pause was recorded: keep this migration and repair forward';
  END IF;
END;
$check$;

ALTER TABLE public.recurring_provider_ops
  DROP CONSTRAINT recurring_provider_ops_request_kind_check,
  ADD CONSTRAINT recurring_provider_ops_request_kind_check CHECK (request_kind IN (
    'create_subscription', 'update_item_amount', 'set_payment_method', 'cancel_subscription',
    'disable_invoice_auto_advance', 'skip_occurrence'));
ALTER TABLE public.recurring_invoice_cases
  DROP CONSTRAINT recurring_invoice_cases_kind_check,
  ADD CONSTRAINT recurring_invoice_cases_kind_check CHECK (kind IN (
    'amount_mismatch', 'retry_fired_anyway', 'unexpected_period', 'skipped_date_paid'));

DROP FUNCTION public.pause_recurring_gift(uuid, uuid, date, date, integer, text);
DROP FUNCTION public.resume_recurring_gift(uuid, uuid, date, integer, text);
DROP FUNCTION public.preview_recurring_pause(uuid, uuid, text, date);
DROP TRIGGER recurring_provider_ops_pause_follow ON public.recurring_provider_ops;
DROP FUNCTION private.follow_recurring_pause_op();

CREATE OR REPLACE FUNCTION private.refresh_recurring_request_task(p_tenant uuid, p_op uuid, p_ended boolean)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  op public.recurring_provider_ops%ROWTYPE;
  item public.mission_control_attention_items%ROWTYPE;
  v_group text;
  v_lost boolean;
  v_waiting boolean;
  v_date text;
  v_title text;
  v_text text;
  v_link jsonb;
  v_task uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT o.* INTO STRICT op
    FROM public.recurring_provider_ops AS o
   WHERE o.tenant_id = p_tenant AND o.id = p_op;
  SELECT g.commitment_status, b.status = 'disconnected'
    INTO STRICT v_group, v_lost
    FROM public.recurring_groups AS g
    JOIN public.payment_account_bindings AS b ON b.tenant_id = g.tenant_id AND b.id = op.binding_id
   WHERE g.tenant_id = p_tenant AND g.id = op.group_id;

  v_waiting := (op.status IN ('parked', 'dead_letter')
                OR (op.status = 'refused' AND op.request_kind = 'cancel_subscription'))
    AND NOT EXISTS (
      SELECT FROM public.recurring_provider_ops AS n
       WHERE n.tenant_id = p_tenant AND n.cohort_id = op.cohort_id
         AND n.request_kind = op.request_kind AND n.cohort_seq > op.cohort_seq
         AND (n.req_params #>> '{change,line_id}', n.req_params #>> '{change,date}', n.req_params ->> 'invoice_id')
             IS NOT DISTINCT FROM
             (op.req_params #>> '{change,line_id}', op.req_params #>> '{change,date}', op.req_params ->> 'invoice_id'))
    AND CASE op.request_kind
      WHEN 'cancel_subscription' THEN v_group = 'stop_pending'
      WHEN 'create_subscription' THEN NOT v_lost AND v_group = 'pending'
      WHEN 'disable_invoice_auto_advance' THEN NOT v_lost AND EXISTS (
        SELECT FROM public.recurring_invoices AS i
         WHERE i.tenant_id = p_tenant AND i.group_id = op.group_id
           AND i.provider_account_id = op.provider_account_id AND i.livemode = op.livemode
           AND i.invoice_id = op.req_params ->> 'invoice_id'
           AND i.invoice_status IN ('draft', 'open', 'payment_failed'))
      WHEN 'skip_occurrence' THEN NOT v_lost AND v_group IN ('active', 'past_due')
        AND COALESCE(private.recurring_skip_invoice(p_tenant, p_op), 'open') IN ('draft', 'open')
      ELSE NOT v_lost AND v_group IN ('active', 'past_due')
    END;

  SELECT a.* INTO item
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = p_tenant AND a.dedupe_key = 'recurring-request:' || p_op::text
     FOR NO KEY UPDATE;

  IF NOT v_waiting THEN
    IF item.id IS NULL THEN
      RETURN;
    END IF;
    UPDATE public.mission_control_tasks AS t
       SET status = 'completed', completed_at = v_now, updated_at = v_now
     WHERE t.tenant_id = p_tenant AND t.id = item.task_id AND t.status IN ('open', 'in_progress');
    UPDATE public.mission_control_attention_items AS a
       SET status = 'resolved', resolved_at = v_now, updated_at = v_now
     WHERE a.tenant_id = p_tenant AND a.id = item.id AND a.status = 'open';
    RETURN;
  END IF;

  IF item.id IS NOT NULL AND NOT (p_ended AND item.status = 'resolved') THEN
    RETURN;
  END IF;

  v_date := pg_catalog.to_char((op.req_params #>> '{change,date}')::date, 'FMMonth FMDD, YYYY');
  v_title := CASE op.request_kind
    WHEN 'cancel_subscription' THEN 'Stop a monthly gift that may still be charged'
    ELSE 'Check a monthly gift request that was not confirmed' END;
  v_link := pg_catalog.jsonb_build_object('destination', CASE op.request_kind
    WHEN 'cancel_subscription' THEN 'stopping_monthly_gifts' ELSE 'monthly_gifts' END);
  v_text := CASE op.request_kind
    WHEN 'cancel_subscription' THEN
      'A donor or staff member asked to stop a monthly gift, but the payment provider has not confirmed the stop. The donor may still be charged. Retry the stop in Contributions. If it cannot be retried there, cancel the subscription with the payment provider.'
    WHEN 'create_subscription' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed the start of a monthly gift. The donor may be charged for a gift that Core still shows as starting. Check the subscription with the payment provider.'
      ELSE
      'A monthly gift did not start, because the request to the payment provider was not made. Contact the donor, who can start the gift again.'
      END
    WHEN 'update_item_amount' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed an amount change for a monthly gift. The donor may be charged the old or the new amount. Check the subscription with the payment provider.'
      ELSE
      'An amount change for a monthly gift was not made. The donor will be charged the last confirmed amount. Contact the donor, who can make the change again.'
      END
    WHEN 'set_payment_method' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed a card change for a monthly gift. The next payment may use the previous card. Check the subscription with the payment provider.'
      ELSE
      'A card change for a monthly gift was not made. The previous card is still in use. Contact the donor, who can make the change again.'
      END
    WHEN 'skip_occurrence' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed that a monthly gift will be skipped on ' || v_date || '. The donor may still be charged for that date. Check the subscription with the payment provider.'
      ELSE
      'A donor asked to skip a monthly gift on ' || v_date || ', but the skip was not made. The donor may still be charged for that date. Contact the donor, who can ask again before then.'
      END
    ELSE
      'A monthly payment failed, and the payment provider has not confirmed that it will not collect it again by itself. The donor may be charged later without notice. Check the invoice with the payment provider.'
    END || ' Commitment ' || op.group_id::text || '.';

  IF item.id IS NOT NULL THEN
    UPDATE public.mission_control_tasks AS t
       SET status = 'open', completed_at = NULL, title = v_title, description = v_text, updated_at = v_now
     WHERE t.tenant_id = p_tenant AND t.id = item.task_id AND t.status = 'completed';
    UPDATE public.mission_control_attention_items AS a
       SET status = 'open', resolved_at = NULL, summary = v_text, details = v_link,
           last_seen_at = v_now, updated_at = v_now
     WHERE a.tenant_id = p_tenant AND a.id = item.id;
    RETURN;
  END IF;

  INSERT INTO public.mission_control_tasks
    (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
  VALUES (p_tenant, v_title, v_text, 'open', 'high', 'payments', 'recurring_request_unconfirmed', 'system')
  RETURNING id INTO v_task;
  INSERT INTO public.mission_control_task_links
    (tenant_id, task_id, record_type, record_id, relationship, metadata)
  VALUES (p_tenant, v_task, 'recurring_provider_op', p_op::text, 'recurring_request_unconfirmed',
          pg_catalog.jsonb_build_object('group_id', op.group_id, 'request_kind', op.request_kind));
  INSERT INTO public.mission_control_attention_items
    (tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at)
  VALUES (p_tenant, v_task, 'recurring-request:' || p_op::text, 'recurring_request_unconfirmed', 'high',
          v_text, v_link, COALESCE(op.parked_at, op.updated_at), v_now);
END $$;

CREATE OR REPLACE FUNCTION private.recurring_skip_facts(p_tenant uuid, p_cohort uuid, p_next date)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH epoch AS (
    SELECT e.anchor_day, e.final_date, (pg_catalog.now() AT TIME ZONE e.giving_tz)::date AS today
      FROM public.recurring_schedule_epochs AS e
     WHERE e.tenant_id = p_tenant AND e.cohort_id = p_cohort
     ORDER BY e.epoch_num DESC
     LIMIT 1
  ), following AS (
    SELECT CASE WHEN e.final_date IS NULL OR d.gift <= e.final_date THEN d.gift END AS gift
      FROM epoch AS e
     CROSS JOIN LATERAL (
       SELECT LEAST(m.first_day + (e.anchor_day - 1), (m.first_day + INTERVAL '1 month')::date - 1) AS gift
         FROM (SELECT (pg_catalog.date_trunc('month', p_next::timestamp) + INTERVAL '1 month')::date AS first_day) AS m
     ) AS d
  ), named AS (
    SELECT o.id, o.status, o.unknown_out, (o.req_params #>> '{change,date}')::date AS gift,
           private.recurring_skip_invoice(p_tenant, o.id) AS invoice_status
      FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = p_tenant AND o.cohort_id = p_cohort AND o.request_kind = 'skip_occurrence'
     ORDER BY o.cohort_seq DESC
     LIMIT 1
  ), skip AS (
    SELECT n.gift,
           CASE
             WHEN p_next IS NULL THEN NULL
             WHEN n.unknown_out THEN 'uncertain'
             WHEN n.gift < e.today - 14
               OR n.invoice_status IN ('paid', 'payment_failed', 'void', 'zero_due', 'reconciliation_needed') THEN NULL
             WHEN n.status = 'parked' THEN 'uncertain'
             WHEN n.status = 'linked' THEN 'confirmed'
             WHEN n.status = 'sending' OR (n.status IN ('queued', 'retry_wait') AND n.gift > e.today) THEN 'requested'
             WHEN n.gift >= e.today THEN 'failed'
           END AS state
      FROM named AS n
     CROSS JOIN epoch AS e
  )
  SELECT pg_catalog.jsonb_build_object(
    'next_date', CASE WHEN EXISTS (SELECT FROM skip AS s WHERE s.state = 'confirmed' AND s.gift = p_next)
                      THEN (SELECT f.gift FROM following AS f) ELSE p_next END,
    'following_date', (SELECT f.gift FROM following AS f),
    'skip', (SELECT pg_catalog.jsonb_build_object('date', s.gift, 'state', s.state) FROM skip AS s WHERE s.state IS NOT NULL),
    'skipped_dates', (
      SELECT COALESCE(pg_catalog.jsonb_agg(d.scheduled_date ORDER BY d.scheduled_date DESC), '[]'::jsonb)
        FROM (
          SELECT r.scheduled_date
            FROM public.recurring_execution_legs AS l
            JOIN public.recurring_occurrences AS r ON r.tenant_id = l.tenant_id AND r.leg_id = l.id
           WHERE l.tenant_id = p_tenant AND l.cohort_id = p_cohort AND r.status = 'skipped'
             AND EXISTS (
               SELECT FROM public.recurring_invoices AS i
                WHERE i.tenant_id = p_tenant AND i.occurrence_id = r.id AND i.invoice_status = 'void')
           ORDER BY r.scheduled_date DESC
           LIMIT 12
        ) AS d));
$$;

CREATE OR REPLACE FUNCTION private.queue_recurring_change(p_tenant uuid, p_user_id uuid, p_donor uuid, p_group uuid, p_rev integer, p_key text, p_kind text, p_change jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g public.recurring_groups;
  c public.recurring_cohorts;
  op public.recurring_provider_ops;
  v_key text;
  v_request jsonb;
  v_sub text;
  v_leg uuid;
  v_idem text;
  v_term integer;
  v_effective date;
  v_total bigint;
  v_fee bigint;
  v_item jsonb;
  v_line uuid;
  v_setup uuid;
  v_answer jsonb;
  v_rev integer;
  v_stop uuid;
  v_record_only boolean;
  v_today date;
  v_occ uuid;
  v_terms record;
BEGIN
  c := private.lock_recurring_cohort(p_tenant,p_donor,p_group,p_kind='cancel_subscription');
  v_record_only := c.ctrl_state='control_lost';
  SELECT * INTO STRICT g FROM public.recurring_groups WHERE tenant_id=p_tenant AND id=p_group;
  IF p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 200 OR p_rev IS NULL THEN
    RAISE EXCEPTION 'Missing request key or revision' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(p_user_id::text||':'||p_key,'UTF8')),'hex');
  v_request := jsonb_build_object('revision',p_rev+1,'change',p_change);
  SELECT * INTO op FROM public.recurring_provider_ops
    WHERE tenant_id=p_tenant AND cohort_id=c.id AND key_digest=v_key;
  IF FOUND THEN
    IF op.request_kind<>p_kind OR (op.req_params->'change') IS DISTINCT FROM p_change
       OR (op.req_params->>'revision')::integer IS DISTINCT FROM p_rev+1 THEN
      RAISE EXCEPTION 'Request key reused' USING ERRCODE='40001';
    END IF;
    IF v_record_only THEN
      IF op.status<>'parked' OR op.park_reason IS DISTINCT FROM 'binding_disconnected' THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSIF p_kind='cancel_subscription' THEN
      PERFORM private.recurring_resend_cancel(p_tenant,c.id);
      SELECT * INTO STRICT op FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND id=op.id;
    ELSE
      PERFORM private.recurring_require_sendable(p_tenant,c.id,op.id);
    END IF;
  ELSIF p_kind='cancel_subscription' AND g.commitment_status='stop_pending' THEN
    IF v_record_only THEN
      SELECT id INTO v_stop FROM public.recurring_provider_ops
       WHERE tenant_id=p_tenant AND cohort_id=c.id AND request_kind='cancel_subscription'
         AND status='parked' AND park_reason='binding_disconnected';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSE
      v_stop := private.recurring_resend_cancel(p_tenant,c.id);
    END IF;
    SELECT * INTO STRICT op FROM public.recurring_provider_ops
      WHERE tenant_id=p_tenant AND id=v_stop;
    v_rev := g.commitment_revision;
  ELSE
    IF g.commitment_revision<>p_rev OR g.commitment_status NOT IN ('active','past_due') THEN
      RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
    END IF;
    SELECT id,sub_id INTO STRICT v_leg,v_sub FROM public.recurring_execution_legs
      WHERE tenant_id=p_tenant AND cohort_id=c.id AND is_current AND sub_id IS NOT NULL
        AND provider_account_id=c.provider_account_id AND livemode=c.livemode;
    v_idem := 'rec:'||p_group;
    v_request := v_request || jsonb_build_object('sub_id',v_sub);
    IF p_kind<>'cancel_subscription' THEN
      PERFORM private.require_recurring_edit(p_tenant,p_group);
      PERFORM private.recurring_require_sendable(p_tenant,c.id,NULL);
    END IF;
    IF p_kind='update_item_amount' THEN
      v_line := (p_change->>'line_id')::uuid;
      IF EXISTS (SELECT FROM public.recurring_provider_ops o
                  WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind=p_kind
                    AND (o.status IN ('queued','sending','retry_wait') OR o.unknown_out)) THEN
        RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE='55000';
      END IF;
      IF (SELECT b.active_cents FROM public.recurring_item_bindings b
           WHERE b.tenant_id=p_tenant AND b.leg_id=v_leg AND b.line_id=v_line AND b.is_current) = (p_change->>'cents')::bigint THEN
        RAISE EXCEPTION 'Amount unchanged' USING ERRCODE='22023';
      END IF;
      v_fee := (p_change->>'fee')::bigint;
      v_effective := private.recurring_next_date(p_tenant,c.id);
      SELECT max(term_rev)+1 INTO v_term FROM public.recurring_line_terms WHERE tenant_id=p_tenant AND group_id=p_group;
      WITH latest AS (
        SELECT DISTINCT ON (l.id) l.id,l.is_fee_cover,l.fund_id,l.missionary_id,t.version_num,
          CASE WHEN l.is_fee_cover THEN v_fee WHEN l.id=v_line THEN (p_change->>'cents')::bigint ELSE b.active_cents END AS amount,
          t.amount_cents <> b.active_cents AS unconfirmed,
          b.item_id
        FROM public.recurring_lines l
        JOIN public.recurring_line_terms t ON t.tenant_id=l.tenant_id AND t.group_id=l.group_id AND t.line_id=l.id
        LEFT JOIN public.recurring_item_bindings b ON b.tenant_id=l.tenant_id AND b.line_id=l.id AND b.leg_id=v_leg AND b.is_current
        WHERE l.tenant_id=p_tenant AND l.group_id=p_group AND l.status='active'
        ORDER BY l.id,t.version_num DESC
      ), changed AS (
        INSERT INTO public.recurring_line_terms
          (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,by_kind,by_user_id)
        SELECT p_tenant,p_group,id,v_term,version_num+1,fund_id,missionary_id,is_fee_cover,amount,v_effective,'donor',p_user_id
          -- A later revision must not inherit an earlier failed proposal on a sibling.
          -- Carry the confirmed cents forward without sending that item again.
          FROM latest WHERE ((id=v_line OR unconfirmed) AND NOT is_fee_cover OR is_fee_cover AND g.cover_fees)
            AND item_id IS NOT NULL AND amount BETWEEN 1 AND 99999999
        RETURNING line_id,amount_cents,is_fee_cover
      )
      SELECT (SELECT CASE WHEN bool_and(item_id IS NOT NULL) THEN sum(amount) END FROM latest WHERE NOT is_fee_cover),
        jsonb_agg(jsonb_build_object('item_id',l.item_id,'line_id',x.line_id,'amount_cents',x.amount_cents) ORDER BY x.is_fee_cover)
          FILTER (WHERE x.line_id=v_line OR x.is_fee_cover)
        INTO v_total,v_item FROM changed x JOIN latest l ON l.id=x.line_id;
      IF v_effective IS NULL OR v_total IS NULL OR v_fee IS DISTINCT FROM (CASE WHEN g.cover_fees THEN round((v_total+30)/0.971)::bigint-v_total ELSE 0 END)
         OR v_total+v_fee NOT BETWEEN 50 AND 99999999 OR jsonb_array_length(v_item) IS DISTINCT FROM (CASE WHEN g.cover_fees THEN 2 ELSE 1 END) THEN
        RAISE EXCEPTION 'Invalid monthly amount or line' USING ERRCODE='22023';
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':update_amount';
      v_request := v_request||jsonb_build_object('items',v_item,'currency',g.currency,'term_rev',v_term,
        'effective_date',v_effective,'new_total_cents',v_total+v_fee,'proration_behavior','none');
    ELSIF p_kind='set_payment_method' THEN
      v_setup := (p_change->>'setup_id')::uuid;
      UPDATE public.recurring_pm_setups SET status='applied',updated_at=now()
        WHERE tenant_id=p_tenant AND id=v_setup AND cohort_id=c.id AND binding_id=c.binding_id
          AND provider_account_id=c.provider_account_id AND livemode=c.livemode AND customer_id=c.customer_id
          AND req_user_id=p_user_id AND status='created' AND setup_intent_id=p_change->>'setup_intent_id'
          AND created_at>clock_timestamp()-interval '1 hour';
      IF NOT FOUND OR (p_change->>'pm_id' ~ '^pm_[a-zA-Z0-9]+$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Unknown card setup' USING ERRCODE='P0002';
      END IF;
      v_idem := v_idem||':pm:'||v_setup||':set_pm';
      v_request := v_request||p_change||jsonb_build_object('proration_behavior','none');
    ELSIF p_kind='skip_occurrence' THEN
      v_effective := (p_change->>'date')::date;
      IF v_effective IS NULL THEN
        RAISE EXCEPTION 'Missing gift date' USING ERRCODE='22023';
      END IF;
      SELECT (clock_timestamp() AT TIME ZONE e.giving_tz)::date INTO STRICT v_today
        FROM public.recurring_schedule_epochs e
       WHERE e.tenant_id=p_tenant AND e.cohort_id=c.id ORDER BY e.epoch_num DESC LIMIT 1;
      IF v_effective<=v_today OR EXISTS (
        SELECT FROM public.recurring_invoices i
          JOIN public.recurring_schedule_epochs e ON e.tenant_id=i.tenant_id AND e.cohort_id=c.id
         WHERE i.tenant_id=p_tenant AND i.group_id=p_group AND i.leg_id=v_leg AND i.reason='subscription_cycle'
           AND (i.period_start AT TIME ZONE e.giving_tz)::date=v_effective) THEN
        RAISE EXCEPTION 'recurring_skip_too_late' USING ERRCODE='55000';
      END IF;
      IF v_effective IS DISTINCT FROM private.recurring_next_date(p_tenant,c.id) THEN
        RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
      END IF;
      IF private.recurring_skip_facts(p_tenant,c.id,v_effective)#>>'{skip,state}' IN ('requested','confirmed','uncertain') THEN
        RAISE EXCEPTION 'recurring_skip_open' USING ERRCODE='55000';
      END IF;
      -- A failed earlier request leaves its row planned. Name the same row again.
      SELECT o.id INTO v_occ FROM public.recurring_occurrences o
       WHERE o.tenant_id=p_tenant AND o.leg_id=v_leg AND o.scheduled_date=v_effective
         AND o.period_start IS NULL AND o.status='scheduled'
       ORDER BY o.occ_num LIMIT 1;
      IF v_occ IS NULL THEN
        SELECT * INTO STRICT v_terms FROM private.recurring_terms_on(p_tenant,p_group,c.id,v_effective,clock_timestamp());
        INSERT INTO public.recurring_occurrences
          (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
        SELECT p_tenant,c.id,v_leg,v_terms.epoch_id,v_terms.term_rev,coalesce(max(o.occ_num),0)+1,v_effective,v_terms.expected_cents,'scheduled'
          FROM public.recurring_occurrences o WHERE o.tenant_id=p_tenant AND o.leg_id=v_leg
        RETURNING id INTO v_occ;
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':skip';
      v_request := v_request||jsonb_build_object('occurrence_id',v_occ,'user_id',p_user_id,'proration_behavior','none');
    ELSIF p_kind='cancel_subscription' THEN
      UPDATE public.recurring_groups SET cancel_at=now(),cancel_kind='donor',cancel_user_id=p_user_id,commitment_status='stop_pending'
        WHERE tenant_id=p_tenant AND id=p_group;
      v_idem := v_idem||':cancel';
      v_request := v_request||jsonb_build_object('invoice_now',false,'prorate',false);
    ELSE
      RAISE EXCEPTION 'Invalid operation' USING ERRCODE='22023';
    END IF;
    UPDATE public.recurring_groups SET commitment_revision=commitment_revision+1,updated_at=now() WHERE tenant_id=p_tenant AND id=p_group;
    UPDATE public.recurring_cohorts SET cohort_rev=cohort_rev+1,updated_at=now() WHERE tenant_id=p_tenant AND id=c.id;
    INSERT INTO public.recurring_provider_ops
      (tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,key_digest,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out,park_reason,parked_at)
    SELECT p_tenant,p_group,c.id,coalesce(max(cohort_seq),0)+1,c.binding_id,c.provider_account_id,c.livemode,
      p_kind,v_idem,v_key,v_request,encode(sha256(convert_to(v_request::text,'UTF8')),'hex'),
      CASE WHEN v_record_only THEN 'parked' ELSE 'queued' END,0,8,now(),false,
      CASE WHEN v_record_only THEN 'binding_disconnected' END,
      CASE WHEN v_record_only THEN clock_timestamp() END
    FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND cohort_id=c.id
    RETURNING * INTO op;
  END IF;
  v_answer := jsonb_build_object('outcome',op.status,'group_id',p_group,'revision',COALESCE(v_rev,p_rev+1),'op_id',op.id);
  IF p_kind='update_item_amount' THEN
    RETURN v_answer||jsonb_build_object('term_rev',op.req_params->'term_rev','effective_date',op.req_params->'effective_date','new_total_cents',op.req_params->'new_total_cents');
  ELSIF p_kind='skip_occurrence' THEN
    RETURN v_answer||jsonb_build_object('effective_date',op.req_params#>'{change,date}');
  ELSIF p_kind='cancel_subscription' THEN
    RETURN v_answer||jsonb_build_object('status',CASE WHEN g.commitment_status='cancelled' THEN 'cancelled' ELSE 'stop_pending' END);
  END IF;
  RETURN v_answer;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_case(
  p_tenant uuid, p_invoice uuid, p_event uuid, p_kind text, p_expected bigint, p_paid bigint, p_currency text
)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_case uuid;
  v_task uuid;
  i record;
BEGIN
  IF p_kind IN ('retry_fired_anyway', 'skipped_date_paid') THEN
    SELECT c.id
      INTO v_case
      FROM public.recurring_invoice_cases AS c
     WHERE c.tenant_id = p_tenant
       AND c.inv_row_id = p_invoice
       AND c.kind = p_kind;
    IF FOUND THEN
      RETURN v_case;
    END IF;
  END IF;

  INSERT INTO public.recurring_invoice_cases
    (tenant_id, inv_row_id, event_id, kind, expected_cents, paid_cents, currency,
     resolved_at, res_outcome, res_reason)
  VALUES (p_tenant, p_invoice, p_event, p_kind, p_expected, p_paid, p_currency,
    CASE WHEN p_kind IN ('retry_fired_anyway', 'skipped_date_paid') THEN pg_catalog.clock_timestamp() END,
    CASE WHEN p_kind IN ('retry_fired_anyway', 'skipped_date_paid') THEN 'dismissed' END,
    CASE p_kind
      WHEN 'retry_fired_anyway'
        THEN 'The gift was recorded automatically when the provider collected the invoice; the task follows up on the retry setting.'
      WHEN 'skipped_date_paid'
        THEN 'The gift was recorded automatically when the provider collected the invoice of a date the donor asked to skip; the task follows up with the donor.'
    END)
  ON CONFLICT (tenant_id, inv_row_id, kind) WHERE resolved_at IS NULL DO NOTHING
  RETURNING id INTO v_case;

  IF v_case IS NULL THEN
    SELECT c.id
      INTO STRICT v_case
      FROM public.recurring_invoice_cases AS c
     WHERE c.tenant_id = p_tenant
       AND c.inv_row_id = p_invoice
       AND c.kind = p_kind
       AND c.resolved_at IS NULL;
    RETURN v_case;
  END IF;

  SELECT x.invoice_id, x.provider_account_id, x.livemode, o.scheduled_date,
         CASE WHEN EXISTS (
           SELECT FROM public.recurring_provider_ops AS s
            WHERE s.tenant_id = p_tenant AND s.group_id = x.group_id AND s.request_kind = 'skip_occurrence'
              AND s.req_params ->> 'occurrence_id' = x.occurrence_id::text
              AND (s.status IN ('linked', 'sending') OR s.unknown_out))
         THEN ' The donor had asked to skip this date.' ELSE '' END AS skip_note
    INTO STRICT i
    FROM public.recurring_invoices AS x
    LEFT JOIN public.recurring_occurrences AS o ON o.tenant_id = x.tenant_id AND o.id = x.occurrence_id
   WHERE x.tenant_id = p_tenant
     AND x.id = p_invoice;

  INSERT INTO public.mission_control_tasks
    (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
  VALUES (
    p_tenant,
    CASE p_kind
      WHEN 'retry_fired_anyway' THEN 'Review a payment reported after automatic collection was disabled'
      WHEN 'skipped_date_paid' THEN 'Review a payment for a date the donor asked to skip'
      ELSE 'Monthly gift invoice needs reconciliation'
    END,
    CASE p_kind
      WHEN 'retry_fired_anyway' THEN pg_catalog.format(
        'The provider reported payment for invoice %s on account %s (livemode %s) after confirming that automatic collection was disabled. One gift was recorded. Check the account''s Smart Retries setting in its Stripe dashboard. Case %s.',
        i.invoice_id, i.provider_account_id, i.livemode, v_case)
      WHEN 'skipped_date_paid' THEN pg_catalog.format(
        'The donor asked to skip the gift of %s, and invoice %s on account %s (livemode %s) still collected %s %s. One gift was recorded. Ask the donor whether to keep or refund it. Case %s.',
        i.scheduled_date, i.invoice_id, i.provider_account_id, i.livemode, p_paid, p_currency, v_case)
      WHEN 'unexpected_period' THEN pg_catalog.format(
        'Invoice %s on account %s (livemode %s) collected %s %s and is not a monthly renewal of its gift. No gift was recorded. Case %s holds it for adoption.',
        i.invoice_id, i.provider_account_id, i.livemode, p_paid, p_currency, v_case) || i.skip_note
      ELSE pg_catalog.format(
        'Invoice %s on account %s (livemode %s) collected %s %s where its terms expect %s. No gift was recorded. Case %s holds it for adoption.',
        i.invoice_id, i.provider_account_id, i.livemode, p_paid, p_currency, p_expected, v_case) || i.skip_note
    END,
    'open',
    'high',
    'payments',
    CASE p_kind WHEN 'retry_fired_anyway' THEN 'recurring_retry_fired' WHEN 'skipped_date_paid' THEN 'recurring_skip_paid' ELSE 'recurring_reconciliation' END,
    'system'
  )
  RETURNING id INTO v_task;

  INSERT INTO public.mission_control_task_links
    (tenant_id, task_id, record_type, record_id, relationship, metadata)
  VALUES (
    p_tenant, v_task, 'recurring_invoice_case', v_case::text, 'recurring_invoice_case_opened',
    pg_catalog.jsonb_build_object('kind', p_kind, 'invoice_id', i.invoice_id, 'event_id', p_event)
  );

  RETURN v_case;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH visible AS NOT MATERIALIZED (
    SELECT r.*,r.commitment_status IN ('active','past_due','stop_pending') AS current_gift
      FROM public.recurring_groups r
     WHERE r.tenant_id=p_tenant AND r.donor_id=p_donor
  )
  -- A gift awaiting proof answers only these keys: no amount, line, date,
  -- invoice or card, until a mailbox code proves the donor gave it.
  SELECT coalesce(jsonb_agg(CASE WHEN r.needs_proof THEN jsonb_build_object(
      'group_id',r.o->'group_id','status',r.o->'status','revision',r.o->'revision',
      'ctrl_state',r.o->'ctrl_state','unverified',true,
      'can_request_stop',r.o->'can_request_stop','stop_failed',r.o->'stop_failed')
    ELSE r.o END ORDER BY r.current_gift DESC,r.created_at DESC,r.id DESC),'[]'::jsonb)
  FROM (SELECT g.needs_proof,g.current_gift,g.created_at,g.id,jsonb_build_object(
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
    'next_date',skips.facts->'next_date','following_date',skips.facts->'following_date',
    'skip',skips.facts->'skip','skipped_dates',skips.facts->'skipped_dates',
    'can_skip',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND skips.facts->>'next_date' IS NOT NULL
      AND coalesce(skips.facts#>>'{skip,state}','failed')='failed'
      AND private.share_lock_tenant(p_tenant)='active',
    'invoice_status',(SELECT i.invoice_status FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant AND i.group_id=g.id
        ORDER BY (i.invoice_status='payment_failed') DESC,i.period_start DESC NULLS LAST,i.created_at DESC,i.id LIMIT 1),
    'card_change',card.outcome,
    'pm_brand',c.pm_brand,'pm_last4',c.pm_last4,'pm_exp_month',c.pm_exp_month,'pm_exp_year',c.pm_exp_year
  ) AS o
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
  CROSS JOIN LATERAL (
    SELECT private.recurring_skip_facts(p_tenant,c.id,
      CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(p_tenant,c.id) END) AS facts
  ) skips
  JOIN LATERAL (
    SELECT giving_tz,anchor_date FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fees'
                   WHEN f.missionary_id IS NOT NULL THEN coalesce((
                     SELECT nullif(private.worker_public_name_in_tenant(p_tenant,m.id),'')
                     FROM public.missionaries m
                     JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
                     WHERE m.tenant_id=p_tenant AND m.id=f.missionary_id AND NOT party.do_not_publish),'Missionary support')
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
  ) lines ON lines.total IS NOT NULL) r;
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
            'event_type',e.event_type,
            'has_subscription',COALESCE(jsonb_typeof(e.raw_payload#>'{data,object,parent,subscription_details,subscription}')='string',false),
            'zero_due',COALESCE(e.raw_payload#>'{data,object,amount_due}'='0'::jsonb,false),
            'invoice_id',CASE WHEN e.event_type LIKE 'invoice.%' THEN e.raw_payload#>>'{data,object,id}' END)
     FROM public.stripe_connect_events e
    WHERE e.tenant_id IS NOT NULL AND NOT e.livemode AND e.event_type = ANY (public.recurring_event_types())
      AND (e.processing_status='received'
        OR (e.processing_status='failed' AND e.next_attempt_at<=clock_timestamp())
        OR (e.processing_status='processing' AND e.lease_expires_at<=clock_timestamp()))
    ORDER BY (e.event_type='invoice.payment_failed') DESC,e.received_at,e.id LIMIT p_limit);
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

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.pause_recurring_gift(uuid, uuid, date, date, integer, text);
DROP FUNCTION tenant_guard.resume_recurring_gift(uuid, uuid, date, integer, text);
DROP FUNCTION tenant_guard.preview_recurring_pause(uuid, uuid, text, date);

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
  agreed_date date;
  rev integer;
  ts timestamptz;
  expiry timestamptz;
  unknown_result boolean;
  terminal text;
  supersedes boolean;
  skip_passed boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF (p_lease BETWEEN 5 AND 900) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid lease' USING ERRCODE='22023';
  END IF;

  tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT b.status AS binding_status, c.ctrl_state, c.customer_id, g.currency,
         g.commitment_status AS group_status, a.recurring_product_id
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
    RETURN (op.res_payload - 'prior_attempts') || jsonb_build_object('outcome','already_linked','op_id',op.id,'status','linked');
  END IF;
  IF NOT ((op.status IN ('queued','retry_wait') AND op.next_at<=ts)
       OR (op.status='sending' AND op.lease_at<=ts AND op.next_at<=ts)) THEN
    RETURN jsonb_build_object('outcome','not_due','op_id',p_op);
  END IF;

  expiry := ts + make_interval(secs=>p_lease);
  unknown_result := op.unknown_out OR op.status='sending';
  -- Never send a skip once its gift date has come. One that may already have
  -- been sent is only read back.
  IF op.request_kind='skip_occurrence' THEN
    IF unknown_result THEN
      terminal := private.recurring_settle_skip(p_tenant_id,p_op);
      IF terminal IS NOT NULL THEN
        RETURN jsonb_build_object('outcome',terminal,'op_id',p_op,'status',terminal);
      END IF;
    END IF;
    SELECT (ts AT TIME ZONE e.giving_tz)::date>=(op.req_params#>>'{change,date}')::date INTO STRICT skip_passed
      FROM public.recurring_schedule_epochs e
     WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1;
    IF skip_passed AND NOT unknown_result THEN
      UPDATE public.recurring_provider_ops
         SET status='refused',last_error='skip_date_passed',lease_at=NULL,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','refused','op_id',p_op,'status','refused');
    END IF;
  END IF;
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
       AND request_kind IN ('update_item_amount','set_payment_method','skip_occurrence')
       AND status IN ('queued','retry_wait') AND NOT unknown_out;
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
    SELECT e.anchor_date INTO STRICT agreed_date
      FROM public.recurring_schedule_epochs e
     WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id AND e.epoch_num=1
       AND e.cadence='monthly' AND e.giving_tz='UTC';
    SELECT jsonb_agg(jsonb_build_object('line_id',l.id,'amount_cents',v.amount_cents) ORDER BY l.line_num)
      INTO items FROM public.recurring_lines l
      JOIN public.recurring_line_terms v ON v.tenant_id=l.tenant_id AND v.group_id=l.group_id AND v.line_id=l.id
     WHERE l.tenant_id=p_tenant_id AND l.group_id=op.group_id AND v.version_num=1;
    request := jsonb_build_object('group_id',op.group_id,'customer_id',ctx.customer_id,
                                 'currency',lower(ctx.currency),'items',items,
                                 'anchor_date',agreed_date,'recovering',unknown_result);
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
      -- A change accepted on the renewal date belongs to the next cycle.
      -- Wait for this leg's old-price invoice, even if delivery crosses midnight.
      IF op.sent_at IS NULL AND EXISTS (
        SELECT FROM (
          SELECT e.anchor_date,e.anchor_day,e.giving_tz,(op.created_at AT TIME ZONE e.giving_tz)::date AS accepted
            FROM public.recurring_schedule_epochs e
           WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id
           ORDER BY e.epoch_num DESC LIMIT 1
        ) s
          JOIN public.recurring_line_terms t ON t.tenant_id=p_tenant_id AND t.group_id=op.group_id AND t.term_rev=rev
         WHERE s.accepted>s.anchor_date AND s.accepted<t.effective_date
           AND s.accepted=least(date_trunc('month',s.accepted::timestamp)::date+(s.anchor_day-1),
                                (date_trunc('month',s.accepted::timestamp)+interval '1 month')::date-1)
           AND NOT EXISTS (
             SELECT FROM public.recurring_invoices i
              WHERE i.tenant_id=p_tenant_id AND i.group_id=op.group_id AND i.leg_id=leg.id
                AND i.provider_account_id=op.provider_account_id AND i.livemode=op.livemode
                AND i.reason='subscription_cycle' AND (i.period_start AT TIME ZONE s.giving_tz)::date=s.accepted)
      ) THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      SELECT jsonb_agg(jsonb_build_object('line_id',b.line_id,'item_id',b.item_id,'amount_cents',v.amount_cents) ORDER BY b.line_id)
        INTO items FROM public.recurring_item_bindings b
        JOIN public.recurring_line_terms v ON v.tenant_id=b.tenant_id AND v.line_id=b.line_id
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND v.group_id=op.group_id AND v.term_rev=rev AND v.amount_cents<>b.active_cents;
      request := request || jsonb_build_object('items',items,'currency',lower(ctx.currency));
    ELSIF op.request_kind='set_payment_method' THEN
      request := request || jsonb_build_object('customer_id',ctx.customer_id);
    ELSIF op.request_kind='skip_occurrence' THEN
      -- A pause voids every invoice not yet finalized. Within four days of a
      -- gift date, wait until that date's invoice is known and no draft.
      IF NOT unknown_result AND EXISTS (
        SELECT FROM (
          SELECT e.anchor_date,e.anchor_day,e.giving_tz,(ts AT TIME ZONE e.giving_tz)::date-n.days AS gift
            FROM public.recurring_schedule_epochs e
           CROSS JOIN pg_catalog.generate_series(0,3) AS n(days)
           WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id
             AND e.epoch_num=(SELECT max(x.epoch_num) FROM public.recurring_schedule_epochs x
                               WHERE x.tenant_id=p_tenant_id AND x.cohort_id=op.cohort_id)
        ) s
         WHERE s.gift>s.anchor_date
           AND s.gift=least(date_trunc('month',s.gift::timestamp)::date+(s.anchor_day-1),
                            (date_trunc('month',s.gift::timestamp)+interval '1 month')::date-1)
           AND NOT EXISTS (
             SELECT FROM public.recurring_invoices i
              WHERE i.tenant_id=p_tenant_id AND i.group_id=op.group_id AND i.leg_id=leg.id
                AND i.provider_account_id=op.provider_account_id AND i.livemode=op.livemode
                AND i.reason='subscription_cycle' AND i.invoice_status<>'draft'
                AND (i.period_start AT TIME ZONE s.giving_tz)::date=s.gift)
      ) THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      request := request || (
        SELECT jsonb_build_object('gift_date',op.req_params#>'{change,date}','giving_tz',e.giving_tz,'confirm_only',skip_passed)
          FROM public.recurring_schedule_epochs e
         WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1);
    END IF;
  END IF;

  UPDATE public.recurring_provider_ops
     SET status='sending', attempts=attempts+1, sent_at=coalesce(sent_at,ts),
         send_deadline=coalesce(send_deadline,ts+interval '23 hours'), lease_at=expiry,
         unknown_out=unknown_result, updated_at=ts
   WHERE tenant_id=p_tenant_id AND id=p_op RETURNING * INTO op;
  RETURN jsonb_build_object('outcome','claimed','op_id',p_op,'tenant_id',p_tenant_id,
    'attempt',op.attempts+coalesce((op.res_payload->>'prior_attempts')::integer,0),'lease_at',expiry,'send_deadline',op.send_deadline,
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
    ELSIF op.request_kind='skip_occurrence' THEN
      UPDATE public.recurring_occurrences SET status='skipped',updated_at=ts
       WHERE tenant_id=p_tenant_id AND leg_id=leg.id AND id=(op.req_params->>'occurrence_id')::uuid
         AND status IN ('scheduled','invoiced');
    END IF;
  ELSE
    IF (result IN ('unknown','not_performed','refused') AND p_res->>'errorCode' ~ '^[a-z][a-z0-9_]{0,63}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid recurring result' USING ERRCODE='22023';
    END IF;
    -- The invoice of the date may have answered while this attempt ran.
    IF op.request_kind='skip_occurrence' THEN
      new_status := private.recurring_settle_skip(p_tenant_id,p_op);
      IF new_status IS NOT NULL THEN
        RETURN payload || jsonb_build_object('outcome',new_status,'op_id',p_op,'status',new_status);
      END IF;
    END IF;
    -- A skip is refused only after reading the subscription, so that answer
    -- also settles an earlier attempt whose outcome was unknown.
    uncertain := result='unknown' OR (op.unknown_out AND NOT (op.request_kind='skip_occurrence' AND result='refused'));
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
  v_items jsonb;
  v_line_source text;
  v_item_total numeric;
  v_fee_cover jsonb;
  v_raised timestamptz;
  v_mismatch text;
  v_gift jsonb;
  v_next text;
  v_outcome text;
  v_skip uuid;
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
         AND NOT EXISTS (
           SELECT FROM public.recurring_provider_ops AS s
            WHERE s.tenant_id = p_tenant_id AND s.cohort_id = c.id
              AND s.request_kind = 'skip_occurrence' AND s.req_params ->> 'occurrence_id' = o.id::text)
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

      SELECT t.epoch_id, t.term_rev, t.expected_cents
        INTO STRICT v_epoch, v_rev, v_expected
        FROM private.recurring_terms_on(p_tenant_id, g.id, c.id, v_date, v_raised) AS t;

      -- A skip names its date before the invoice exists. Attach the invoice
      -- to that row, with the terms in force when the invoice was raised.
      IF v_reason = 'subscription_cycle' AND v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
        SELECT o.id
          INTO v_occ
          FROM public.recurring_occurrences AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.leg_id = v_leg
           AND o.scheduled_date = v_date
           AND o.period_start IS NULL
           AND o.status IN ('scheduled', 'skipped', 'cancelled')
           AND EXISTS (
             SELECT FROM public.recurring_provider_ops AS s
              WHERE s.tenant_id = p_tenant_id AND s.cohort_id = c.id
                AND s.request_kind = 'skip_occurrence' AND s.req_params ->> 'occurrence_id' = o.id::text)
         ORDER BY o.occ_num
         LIMIT 1
           FOR NO KEY UPDATE;
        UPDATE public.recurring_occurrences AS o
           SET period_start = v_ps,
               period_end = v_pe,
               epoch_id = v_epoch,
               term_rev = v_rev,
               expected_cents = v_expected,
               updated_at = pg_catalog.clock_timestamp()
         WHERE o.tenant_id = p_tenant_id
           AND o.id = v_occ;
      END IF;
    END IF;

    IF v_occ IS NULL THEN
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

  -- The skip of this date that reached the provider, or may have.
  SELECT s.id
    INTO v_skip
    FROM public.recurring_provider_ops AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.cohort_id = c.id
     AND s.request_kind = 'skip_occurrence'
     AND s.req_params ->> 'occurrence_id' = inv.occurrence_id::text
     AND (s.status IN ('linked', 'sending') OR s.unknown_out)
   ORDER BY s.cohort_seq DESC
   LIMIT 1;

  v_key := pg_catalog.format('inv:%s:%s:%s:disable_auto_advance', v_account, v_live::text, v_invoice);

  IF v_effect = 'payment_failed' THEN
    UPDATE public.recurring_occurrences AS o
       SET status = 'failed',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND (o.status IN ('scheduled', 'invoiced')
            OR (o.status = 'skipped'
                AND inv.invoice_status NOT IN ('paid', 'void', 'zero_due', 'reconciliation_needed')));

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
       SET status = CASE WHEN v_reason = 'subscription_create' THEN 'not_started'
                         WHEN v_skip IS NOT NULL THEN 'skipped' ELSE 'cancelled' END,
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND (o.status IN ('scheduled', 'invoiced', 'failed') OR (v_skip IS NOT NULL AND o.status = 'cancelled'));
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

    -- The event lists only the provider's first few lines. When it says more
    -- exist, the complete list read with the payments stands in for it and
    -- must pass every check below. Anything less stays incomplete.
    v_items := v_obj -> 'lines';
    v_line_source := 'event';
    IF (v_items -> 'has_more') = 'true'::jsonb
       AND (p_payments ->> 'id') = v_invoice
       AND pg_catalog.jsonb_typeof(p_payments #> '{lines,data}') = 'array'
       AND (p_payments #> '{lines,has_more}') = 'false'::jsonb THEN
      v_items := p_payments -> 'lines';
      v_line_source := 'provider_read';
    END IF;

    IF pg_catalog.jsonb_typeof(v_items -> 'data') = 'array'
       AND (v_items -> 'has_more') = 'false'::jsonb THEN
      SELECT pg_catalog.jsonb_object_agg(b.line_id::text, x.value -> 'amount'),
             pg_catalog.sum((x.value ->> 'amount')::numeric)
        INTO v_item_map, v_item_total
        FROM pg_catalog.jsonb_array_elements(v_items -> 'data') AS x
        JOIN public.recurring_item_bindings AS b
          ON b.tenant_id = p_tenant_id
         AND b.leg_id = v_leg
         AND b.item_id = x.value #>> '{parent,subscription_item_details,subscription_item}'
       WHERE x.value ->> 'currency' = v_currency
         AND pg_catalog.jsonb_typeof(x.value -> 'amount') = 'number'
         AND x.value ->> 'amount' ~ '^(0|[1-9][0-9]{0,17})$'
         AND (NOT g.cover_fees OR
              COALESCE(x.value #> '{parent,subscription_item_details,proration}', 'false'::jsonb) = 'false'::jsonb)
      HAVING pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_items -> 'data');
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
      IF v_skip IS NOT NULL THEN
        v_case := private.recurring_case(p_tenant_id, inv.id, p_event, 'skipped_date_paid',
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

  -- The invoice settles a skip whose answer never came. One that is being
  -- sent is settled by its report or its next claim, behind the cohort's lock.
  PERFORM private.recurring_settle_skip(p_tenant_id, s.id)
     FROM public.recurring_provider_ops AS s
    WHERE s.tenant_id = p_tenant_id AND s.cohort_id = c.id AND s.request_kind = 'skip_occurrence'
      AND s.unknown_out AND s.status <> 'sending';

  RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'group_id', g.id,
    'occurrence_id', inv.occurrence_id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id',
    'case_id', v_case,
    'disable_op_id', v_op,
    'fee_cover', v_fee_cover,
    'giver_holds', v_giver_holds,
    'line_source', v_line_source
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
  ), "skips" AS (
    SELECT DISTINCT ON (s.group_id) s.group_id,
           private.recurring_skip_facts(v_ctx.tenant_id, c.id,
             CASE WHEN s.commitment_status IN ('active', 'past_due')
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
           'next_date', sk.facts -> 'next_date',
           -- A donor's request is shown once it holds, never while it is open.
           'skipped_next', CASE WHEN sk.facts #>> '{skip,state}' = 'confirmed' THEN sk.facts #> '{skip,date}' END,
           'skipped_dates', COALESCE(sk.facts -> 'skipped_dates', '[]'::jsonb),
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
    FROM "shown" AS s
    LEFT JOIN "skips" AS sk ON sk.group_id = s.group_id;

  RETURN v_rows;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.recurring_schedule_facts(uuid, uuid, date);
DROP FUNCTION private.record_recurring_pause(uuid, uuid, uuid, uuid, integer, text, text, jsonb);
DROP FUNCTION private.recurring_hold_changed(uuid, uuid);
DROP FUNCTION private.recurring_pause_busy(uuid, uuid);
DROP FUNCTION private.recurring_pause_plan(uuid, uuid, text, date);
DROP FUNCTION private.recurring_resume_task(uuid, uuid, uuid, text);
DROP FUNCTION private.look_at_recurring_pause(uuid, uuid);
DROP FUNCTION private.see_recurring_hold(uuid, uuid, uuid, timestamptz, text, timestamptz);
DROP FUNCTION private.recurring_hold_payload(public.recurring_provider_ops, text);
DROP FUNCTION private.settle_recurring_hold(uuid, uuid, timestamptz, text, timestamptz);
DROP FUNCTION private.queue_recurring_check(uuid, uuid, timestamptz);
DROP FUNCTION private.queue_recurring_system_op(uuid, uuid, text, jsonb, timestamptz);
DROP FUNCTION private.recurring_group_task(uuid, uuid, text, text, text, text, boolean);
DROP FUNCTION private.recurring_hold_reached(public.recurring_provider_ops, text, timestamptz);
DROP FUNCTION private.recurring_hold_expected(uuid, uuid, text, timestamptz);
DROP FUNCTION private.recurring_skip_in_force(uuid, uuid, date);
DROP FUNCTION private.recurring_is_skip_hold(text, timestamptz, date, text);
DROP FUNCTION private.recurring_invoice_awaited(uuid, uuid, uuid, timestamptz, boolean);
DROP FUNCTION private.recurring_held_pause(uuid, uuid);
DROP FUNCTION private.recurring_open_pause(uuid, uuid, date);
DROP FUNCTION private.recurring_date_paused(uuid, uuid, date);
DROP FUNCTION private.recurring_gift_dates(uuid, uuid, date, date);

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL AND (record_type = 'recurring_pause_events'
    OR (record_type = 'recurring_execution_legs' AND field_key IN ('pause_behavior', 'pause_resumes_at', 'pause_seen_at')));
DROP TABLE public.recurring_pause_events;
ALTER TABLE public.recurring_execution_legs
  DROP COLUMN pause_behavior, DROP COLUMN pause_resumes_at, DROP COLUMN pause_seen_at;

NOTIFY pgrst, 'reload schema';
COMMIT;
