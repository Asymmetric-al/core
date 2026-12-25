-- Down for 20270357383000_al2671_follow_ups_ask_again.sql.
-- Restores the three functions and takes the column grant back. A follow-up
-- that opened again stays open. No application change has to go first.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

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
      -- A pause that was not made asks for nothing once every date it named has
      -- its invoice. One without an end, or one that may stand, keeps asking.
      WHEN 'pause_collection' THEN NOT v_lost AND v_group IN ('active', 'past_due')
        AND (op.unknown_out OR op.req_params #>> '{change,resumes_on}' IS NULL OR EXISTS (
          SELECT FROM private.recurring_gift_dates(p_tenant, op.cohort_id, (op.req_params ->> 'first_date')::date,
              (op.req_params #>> '{change,resumes_on}')::date - 1) AS d(gift)
           WHERE NOT EXISTS (
             SELECT FROM public.recurring_invoices AS i
               JOIN LATERAL (SELECT s.giving_tz FROM public.recurring_schedule_epochs AS s
                              WHERE s.tenant_id = p_tenant AND s.cohort_id = op.cohort_id
                              ORDER BY s.epoch_num DESC LIMIT 1) AS e ON true
              WHERE i.tenant_id = p_tenant AND i.group_id = op.group_id AND i.reason = 'subscription_cycle'
                AND i.invoice_status NOT IN ('draft', 'open')
                AND (i.period_start AT TIME ZONE e.giving_tz)::date = d.gift)))
      WHEN 'resume_collection' THEN false
      WHEN 'check_collection' THEN false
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
    WHEN 'cancel_subscription' THEN 'stopping_monthly_gifts' ELSE 'monthly_gifts' END,
    'answers', private.monthly_request_answers(op.request_kind));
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
    WHEN 'pause_collection' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed that a monthly gift is paused. The donor may still be charged. Check the subscription with the payment provider.'
      ELSE
      'A donor asked to pause a monthly gift, but the pause was not made. The donor may still be charged. Contact the donor, who can ask again.'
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

CREATE OR REPLACE FUNCTION private.recurring_group_task(
  p_tenant uuid, p_group uuid, p_issue text, p_key text, p_title text, p_text text, p_again boolean
)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_task uuid;
BEGIN
  IF EXISTS (
    SELECT FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
     WHERE l.tenant_id = p_tenant AND l.record_type = 'recurring_group' AND l.record_id = p_group::text
       AND l.relationship = p_issue AND l.metadata ->> 'key' = p_key
       AND (NOT p_again OR t.status IN ('open', 'in_progress'))) THEN
    RETURN;
  END IF;
  INSERT INTO public.mission_control_tasks
    (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
  VALUES (p_tenant, p_title, p_text, 'open', 'high', 'payments', p_issue, 'system')
  RETURNING id INTO v_task;
  INSERT INTO public.mission_control_task_links
    (tenant_id, task_id, record_type, record_id, relationship, metadata)
  VALUES (p_tenant, v_task, 'recurring_group', p_group::text, p_issue, pg_catalog.jsonb_build_object('key', p_key));
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_resume_task(p_tenant uuid, p_group uuid, p_pause uuid, p_reason text)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.recurring_group_task(p_tenant, p_group, 'recurring_resume_blocked', p_pause::text,
    'A paused monthly gift could not start again',
    CASE p_reason
      WHEN 'account_disconnected' THEN pg_catalog.format(
        'Monthly gift %s is still paused at the payment provider: the Stripe account is not connected. Core cannot start this gift again by itself. Check the subscription in Stripe.', p_group)
      WHEN 'outcome_unknown' THEN pg_catalog.format(
        'Monthly gift %s may still be paused at the payment provider: Core asked to start it again and got no answer. Check the subscription in Stripe. Core asks again once a day.', p_group)
      ELSE pg_catalog.format('Monthly gift %s is still paused at the payment provider: %s Core looks again once a day and when the donor changes the card.',
        p_group, CASE p_reason
          WHEN 'card_missing' THEN 'no card is saved for it. Ask the donor to add a card.'
          WHEN 'card_expired' THEN 'its card has expired. Ask the donor to change the card.'
          WHEN 'collection_changed' THEN 'its collection setting was changed in Stripe. Check the subscription there.'
          ELSE 'the provider did not accept the change. Check the subscription in Stripe.' END) END,
    false);
$$;

REVOKE UPDATE (last_seen_at) ON public.mission_control_attention_items FROM tenant_guard;

COMMIT;
