-- AL-2671 / FR-148: staff are told of a monthly gift request that the payment
-- provider never confirmed.
--
-- A request that runs out of attempts, or that can no longer be sent, ends as
-- parked or dead_letter. A gift or refund request that ends so opens a task.
-- A monthly gift request opened none, whichever function ended it, so a donor
-- whose stop was never confirmed went on being charged while the only sign was
-- "Stop failed" on that gift in Contributions.
--
-- One trigger on public.recurring_provider_ops covers every writer:
-- record_recurring_op_result, claim_recurring_op, a disconnected account, and
-- a stop recorded on an account Core has lost. None of them is replaced.
--
-- One request has at most one task and one Needs Attention item, held to one
-- by the item's key 'recurring-request:<request id>'. The text is fixed here.
-- It names the commitment as Contributions shows it, and no person, fund or
-- provider object. Only staff who hold contributions.apply_corrections, the
-- capability that retries a stop, read the item.
--
-- The item is resolved and the task completed when the request
--   * is sent again, confirmed, settled by its invoice or abandoned;
--   * is followed by a newer request for the same thing: the same line for an
--     amount, the same date for a skip;
--   * no longer matters: the gift ended, a stop replaced a change to it, or
--     the invoice of the failed payment or of the skipped date is final.
-- A request that is sent again and ends the same way reopens its own task. An
-- item that staff dismissed stays dismissed.
--
-- No task opens for a start, a change or a skip on a disconnected account:
-- payment_account_disconnected already tells staff about that account. A stop
-- on such an account has its own task, because the account's task does not say
-- that a donor asked to stop. A refused request opens a task only if it is a
-- stop: the donor sees every other refusal and can act on it.
--
-- Nothing here sends a request or changes a request, a gift or an invoice.
-- The last block opens the task of each request that ended before this file.
--
-- Locks: a short lock on public.recurring_groups, recurring_invoices,
-- recurring_provider_ops and mission_control_attention_items, none of them a
-- listed large table. No existing row is rewritten.
--
-- Recovery. Nothing here is written to run twice: a run lost between its
-- COMMIT and its ledger row stops on the next run at its first CREATE
-- (private.refresh_recurring_request_task, 42723). This file has committed
-- when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.refresh_recurring_request_task(uuid,uuid,boolean)') IS NOT NULL AS committed;
-- Check ends
-- Then follow the steps of docs/ops/release-job.md, "If the migration
-- committed but its ledger row is missing", with this check and this file's
-- version, 20270355010000, in place of the section's own.
--
-- Down: rollback_20270355010000_al2671_unconfirmed_monthly_requests.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.refresh_recurring_request_task(p_tenant uuid, p_op uuid, p_ended boolean)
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

CREATE FUNCTION private.recurring_request_task_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_group uuid;
BEGIN
  IF TG_TABLE_NAME = 'recurring_provider_ops' THEN
    PERFORM private.refresh_recurring_request_task(NEW.tenant_id, NEW.id, true);
    v_group := NEW.group_id;
  ELSIF TG_TABLE_NAME = 'recurring_groups' THEN
    v_group := NEW.id;
  ELSE
    v_group := NEW.group_id;
  END IF;

  IF TG_TABLE_NAME <> 'recurring_provider_ops' OR TG_OP = 'INSERT' THEN
    PERFORM private.refresh_recurring_request_task(o.tenant_id, o.id, false)
       FROM public.recurring_cohorts AS c
       JOIN public.recurring_provider_ops AS o ON o.tenant_id = c.tenant_id AND o.cohort_id = c.id
      WHERE c.tenant_id = NEW.tenant_id AND c.group_id = v_group
        AND o.status IN ('parked', 'dead_letter', 'refused');
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION private.refresh_recurring_request_task(uuid, uuid, boolean),
                       private.recurring_request_task_changed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER recurring_request_task_group
AFTER UPDATE OF commitment_status ON public.recurring_groups
FOR EACH ROW WHEN (OLD.commitment_status IS DISTINCT FROM NEW.commitment_status)
EXECUTE FUNCTION private.recurring_request_task_changed();

CREATE TRIGGER recurring_request_task_invoice
AFTER INSERT OR UPDATE OF invoice_status ON public.recurring_invoices
FOR EACH ROW WHEN (NEW.invoice_status NOT IN ('draft', 'open'))
EXECUTE FUNCTION private.recurring_request_task_changed();

CREATE TRIGGER recurring_request_task_asked
AFTER INSERT ON public.recurring_provider_ops
FOR EACH ROW EXECUTE FUNCTION private.recurring_request_task_changed();

CREATE TRIGGER recurring_request_task_ended
AFTER UPDATE OF status ON public.recurring_provider_ops
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status
                   AND (OLD.status IN ('parked', 'dead_letter', 'refused')
                        OR NEW.status IN ('parked', 'dead_letter', 'refused')))
EXECUTE FUNCTION private.recurring_request_task_changed();

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute',
                            'recurring_request_unconfirmed')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

DO $backfill$
DECLARE
  work record;
BEGIN
  FOR work IN
    SELECT o.tenant_id, o.id FROM public.recurring_provider_ops AS o
     WHERE o.status IN ('parked', 'dead_letter', 'refused')
     ORDER BY o.tenant_id, o.id
  LOOP
    PERFORM private.refresh_recurring_request_task(work.tenant_id, work.id, true);
  END LOOP;
END $backfill$;

COMMIT;
