-- AL-2671 / FR-150: staff can close a follow-up about a monthly gift, and every
-- monthly gift task has one.
--
-- 20270355010000 opens a task and a Needs Attention item for a monthly gift
-- request that the payment provider never confirmed. Staff could deal with it at
-- the provider, but nothing closed the item. Eight other monthly gift tasks had
-- no item at all, so no screen showed them:
--   recurring_reconciliation, recurring_retry_fired, recurring_skip_paid and
--     recurring_pause_paid (private.recurring_case);
--   recurring_subscription_conflict (tenant_guard.apply_subscription_state);
--   recurring_resume_blocked, recurring_collection_changed and
--     recurring_pause_overran (private.recurring_group_task).
--
--   * tenant_guard.close_monthly_follow_up(uuid, uuid, timestamptz, text, text)
--     and its public wrapper, new: one staff command for one item, for staff who
--     hold contributions.apply_corrections, as the staff stop. The answer is
--     in_place or not_in_place (what staff found or did at the provider, only
--     for an unconfirmed request) or dismissed (every kind), with a reason of 3
--     to 500 characters. It closes the item and its task and writes one row in
--     public.audit_logs. It writes nothing else: the request, the gift, its
--     amount, card, dates and invoices keep their values, no request becomes
--     due, and an unconfirmed gift is still shown as unconfirmed.
--       - A stop, or a payment that may be collected again, cannot be settled as
--         not in place, because the donor can still be charged (55000).
--       - A request that is no longer unconfirmed is refused (40001).
--       - The caller sends the last_seen_at of the item as they read it. It
--         changes each time the item opens again, and when its text or urgency
--         changes, so an answer to an earlier opening is refused (40001). A
--         report that changes nothing leaves it as it is.
--       - The second of two people is told that the item was already closed, and
--         nothing is recorded for them.
--     A settled stop that is sent again and ends the same way opens its item
--     again. A dismissed one stays dismissed, as before.
--     For a request it locks the gift, then the request, then the item. The
--     provider's report (tenant_guard.apply_invoice) and the staff stop also
--     lock the gift first, and the worker never waits for a gift while it holds
--     a request. For every other kind it locks the task, then the item.
--   * private.refresh_task_attention(uuid, uuid), replaced: it also keeps an item
--     for the eight kinds. The text is fixed here and names the commitment, no
--     person, amount or provider object. The item ends when its task closes, when
--     a held payment is adopted, when a blocked gift starts again, and, for the
--     three kinds about the state of a gift, when that gift ends. Its other
--     kinds are unchanged.
--   * private.monthly_request_answers(text), new: the answers that a request of
--     one kind can take. The command checks them.
--   * private.refresh_recurring_request_task(uuid, uuid, boolean), replaced: it
--     also stores those answers in the details of the item, so the Tasks page
--     offers them and no other. The items of the eight kinds store "dismissed".
--   * private.monthly_task_attention_changed(), new, with five triggers.
--   * The staff policy on public.mission_control_attention_items shows the eight
--     kinds only to holders of contributions.apply_corrections.
--   * The guard may read seven columns of public.mission_control_attention_items
--     and close an item in its own organization, and may store why a task was
--     dismissed.
--
-- The last blocks store the answers in the open items of unconfirmed requests,
-- and add an item for each open task of the eight kinds. That item keeps the
-- date of its task, so newer follow-ups stay ahead of it in the list of the 100
-- most recently seen. The running release lists the new items under their stored
-- kind until the new release names them.
--
-- Locks: public.recurring_groups, recurring_provider_ops,
-- recurring_invoice_cases, mission_control_tasks, mission_control_task_links and
-- mission_control_attention_items, in that order. Only recurring_groups is a
-- listed large table: it gets a trigger and is not read or rewritten. The locks
-- are held until this file commits: nobody can write to the first five or read
-- the last one meanwhile. That time grows with the number of open tasks: about 2
-- seconds for 10,000 on a test machine, and well under a second for a few
-- hundred. Count them before the release:
--   SELECT count(*) FROM public.mission_control_tasks
--    WHERE created_by_kind = 'system' AND status IN ('open', 'in_progress')
--      AND source_module = 'payments' AND issue_type LIKE 'recurring%'
--      AND issue_type <> 'recurring_request_unconfirmed';
-- If a lock is not free within 5 seconds, it stops, changes nothing and can be
-- run again. If this file and another transaction wait for each other, Postgres
-- stops one of the two: this file, as above, or the other one, for example a
-- donor's pause or a provider's report, which then has to be sent again. Run it
-- at a quiet time.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check is true
-- only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('public.close_monthly_follow_up(uuid,uuid,timestamp with time zone,text,text)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357363200.
--
-- Grants: docs/security/function-execute-grants/al-2671-settle-monthly-requests.md.
-- Down: rollback_20270357363200_al2671_settle_monthly_requests.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
BEGIN
  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('private.refresh_task_attention(uuid,uuid)'))
     IS DISTINCT FROM 'f169ffa5e96f58da5f84174b71e156db' THEN
    RAISE EXCEPTION 'Unexpected definition of private.refresh_task_attention(uuid,uuid)';
  END IF;

  IF (SELECT pg_catalog.md5(p.prosrc)
        FROM pg_catalog.pg_proc AS p
       WHERE p.oid = pg_catalog.to_regprocedure('private.refresh_recurring_request_task(uuid,uuid,boolean)'))
     IS DISTINCT FROM '8e3bc1fcbbcc35fe856d3d55da778eb8' THEN
    RAISE EXCEPTION 'Unexpected definition of private.refresh_recurring_request_task(uuid,uuid,boolean)';
  END IF;
END
$check$;

CREATE FUNCTION private.monthly_request_answers(p_kind text)
RETURNS text[] LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_kind IN ('cancel_subscription', 'disable_invoice_auto_advance') THEN ARRAY['in_place', 'dismissed']
    ELSE ARRAY['in_place', 'not_in_place', 'dismissed'] END;
$$;

REVOKE ALL ON FUNCTION private.monthly_request_answers(text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.monthly_request_answers(text) TO tenant_guard;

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

CREATE OR REPLACE FUNCTION private.refresh_task_attention(p_tenant uuid, p_task uuid)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = '' AS $$
DECLARE
  t public.mission_control_tasks%ROWTYPE;
  applies boolean := false;
  instruction text;
  link jsonb := '{}'::jsonb;
  gift uuid;
  commitment uuid;
  readable boolean;
  staged uuid;
  seen timestamptz := pg_catalog.clock_timestamp();
BEGIN
  -- The registry. Every other task kind is left to its own projection.
  SELECT * INTO t FROM public.mission_control_tasks AS task
   WHERE task.tenant_id = p_tenant AND task.id = p_task AND task.created_by_kind = 'system'
     AND ((task.source_module = 'payments'
           AND task.issue_type IN ('payment_account_disconnected','payment_account_restricted',
             'recurring_reconciliation', 'recurring_retry_fired',
             'recurring_skip_paid', 'recurring_pause_paid',
             'recurring_subscription_conflict', 'recurring_resume_blocked',
             'recurring_collection_changed', 'recurring_pause_overran'))
       OR (task.source_module = 'contribution_operations' AND task.issue_type = 'receipt_failed'))
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  IF t.issue_type = 'receipt_failed' THEN
    SELECT d.id, d.intake_format = 'legacy_header' OR d.status IN ('processing','completed','failed','refunded'),
           CASE WHEN pg_catalog.pg_input_is_valid(l.metadata->>'staged_gift_id', 'uuid')
                THEN (l.metadata->>'staged_gift_id')::uuid END
      INTO gift, readable, staged
      FROM public.mission_control_task_links AS l
      JOIN public.donations AS d ON d.tenant_id = l.tenant_id
       AND d.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
     WHERE l.tenant_id = p_tenant AND l.task_id = p_task
       AND l.record_type = 'contribution' AND l.relationship = 'bulk_action_failure'
     ORDER BY l.created_at, l.id LIMIT 1;
    -- Any receipt resend queued for the gift since the failure did the work.
    applies := gift IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.workflow_dispatch_requests AS w
       WHERE w.tenant_id = p_tenant AND w.subject_type = 'staged_gift' AND w.subject_id = staged::text
         AND w.workflow_name = 'contributions/receipt-resend.requested'
         AND w.context->>'donationId' = gift::text AND w.created_at >= t.created_at
    );
    instruction := 'A bulk resend could not queue this receipt. Staff with permission to manage receipts can retry from the contribution.';
    IF readable THEN link := pg_catalog.jsonb_build_object('contributionId', gift); END IF;
  ELSIF t.issue_type LIKE 'recurring%' THEN
    SELECT g.id,
           CASE t.issue_type
             WHEN 'recurring_reconciliation' THEN c.resolved_at IS NULL
             WHEN 'recurring_resume_blocked' THEN g.commitment_status IN ('active', 'past_due') AND EXISTS (
               SELECT FROM public.recurring_cohorts AS x
                WHERE x.tenant_id = p_tenant AND x.group_id = g.id
                  AND private.recurring_held_pause(p_tenant, x.id)::text = l.metadata ->> 'key')
             WHEN 'recurring_collection_changed' THEN g.commitment_status NOT IN ('cancelled', 'not_started')
             WHEN 'recurring_subscription_conflict' THEN g.commitment_status NOT IN ('cancelled', 'not_started')
             ELSE true END
      INTO commitment, applies
      FROM public.mission_control_task_links AS l
      LEFT JOIN public.recurring_invoice_cases AS c ON c.tenant_id = p_tenant AND l.record_type = 'recurring_invoice_case'
       AND c.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
      LEFT JOIN public.recurring_invoices AS i ON i.tenant_id = p_tenant AND i.id = c.inv_row_id
      JOIN public.recurring_groups AS g ON g.tenant_id = p_tenant
       AND g.id = CASE WHEN l.record_type = 'recurring_invoice_case' THEN i.group_id
                       WHEN l.record_type = 'recurring_group' AND pg_catalog.pg_input_is_valid(l.record_id, 'uuid')
                       THEN l.record_id::uuid END
     WHERE l.tenant_id = p_tenant AND l.task_id = p_task
       AND l.relationship IN ('recurring_invoice_case_opened', t.issue_type)
     ORDER BY l.created_at, l.id LIMIT 1;
    applies := COALESCE(applies, false);
    instruction := CASE t.issue_type
      WHEN 'recurring_reconciliation' THEN
        'A payment for a monthly gift does not match that gift, so no gift was recorded for it. Review the payment in Contributions.'
      WHEN 'recurring_retry_fired' THEN
        'The payment provider collected a failed monthly payment again after Core had turned that off. One gift was recorded. Check the retry settings with the payment provider.'
      WHEN 'recurring_skip_paid' THEN
        'A monthly gift was charged on a date the donor asked to skip. One gift was recorded. Ask the donor whether to keep or refund it.'
      WHEN 'recurring_pause_paid' THEN
        'A monthly gift was charged on a date the donor had paused. One gift was recorded. Ask the donor whether to keep or refund it.'
      WHEN 'recurring_subscription_conflict' THEN
        'The payment provider sent two different reports about a monthly gift at the same moment, so Core kept the first one. Check the status of the subscription with the payment provider.'
      WHEN 'recurring_resume_blocked' THEN
        'A paused monthly gift could not start again. Check the card and the subscription with the payment provider.'
      WHEN 'recurring_collection_changed' THEN
        'The payment provider reported a change to the collection of a monthly gift that Core did not ask for. Ask who changed it, then check the subscription with the payment provider.'
      ELSE
        'A monthly gift was not taken after its pause had ended, and it will not be collected later. Tell the donor if they expected it.'
    END || ' Commitment ' || commitment::text || '.';
    link := '{"destination":"monthly_gifts","answers":["dismissed"]}'::jsonb;
  ELSE
    applies := EXISTS (
      SELECT 1 FROM public.mission_control_task_links AS l
      JOIN public.payment_account_bindings AS b ON b.tenant_id = l.tenant_id
       AND b.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
       WHERE l.tenant_id = p_tenant AND l.task_id = p_task AND l.record_type = 'payment_account_binding'
         AND ((t.issue_type = 'payment_account_disconnected'
               AND l.relationship = 'disconnected_binding' AND b.status = 'disconnected')
           OR (t.issue_type = 'payment_account_restricted'
               AND l.relationship = 'restricted_binding' AND b.status = 'restricted'
               -- apply_account_event links the new task while its event is processing.
               -- It then stamps processed_at with the binding's restricted_at. Earlier
               -- episodes can share task.created_at but cannot own this restriction.
               AND EXISTS (
                 SELECT 1 FROM public.stripe_connect_events AS e
                  WHERE e.tenant_id = b.tenant_id AND e.provider_account_id = b.provider_account_ref
                    AND e.livemode = b.livemode AND e.stripe_event_id = l.metadata->>'stripe_event_id'
                    AND (e.processing_status = 'processing'
                         OR (e.processed_at = b.restricted_at AND e.processing_outcome->>'task_id' = p_task::text))
               )))
    );
    instruction := CASE t.issue_type
      WHEN 'payment_account_disconnected' THEN
        'A payment account was disconnected. Core cannot accept new gifts through that account. The provider may still charge donors for monthly gifts outside Core. Review payment settings.'
      ELSE
        'The provider restricted a payment account. Core cannot accept new gifts through that account. Payments, refunds and disputes are still recorded. Review payment settings.'
    END;
    link := '{"destination":"payment_settings"}'::jsonb;
  END IF;

  applies := applies AND t.status IN ('open','in_progress');
  IF NOT applies THEN
    UPDATE public.mission_control_attention_items AS a
       SET status = 'resolved', resolved_at = seen, updated_at = seen
     WHERE a.tenant_id = p_tenant AND a.dedupe_key = 'task-attention:' || p_task AND a.status = 'open';
    RETURN;
  END IF;

  -- A staff dismissal or suppression is never undone. A source that applies
  -- again reopens its own resolved item.
  INSERT INTO public.mission_control_attention_items AS a
    (tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at)
  VALUES (p_tenant, p_task, 'task-attention:' || p_task, t.issue_type, t.urgency, instruction, link, t.created_at, seen)
  ON CONFLICT (tenant_id, dedupe_key) DO UPDATE
     SET status = 'open', resolved_at = NULL, issue_type = EXCLUDED.issue_type, urgency = EXCLUDED.urgency,
         summary = EXCLUDED.summary, details = EXCLUDED.details, last_seen_at = seen, updated_at = seen
   WHERE a.status IN ('open','resolved')
     AND (a.status = 'resolved' OR (a.issue_type, a.urgency, a.summary, a.details)
          IS DISTINCT FROM (EXCLUDED.issue_type, EXCLUDED.urgency, EXCLUDED.summary, EXCLUDED.details));
END $$;

CREATE FUNCTION private.monthly_task_attention_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_kind text := 'recurring_group';
  v_record text;
BEGIN
  IF TG_TABLE_NAME = 'mission_control_tasks' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'mission_control_task_links' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.task_id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'recurring_invoice_cases' THEN
    v_kind := 'recurring_invoice_case';
    v_record := NEW.id::text;
  ELSIF TG_TABLE_NAME = 'recurring_provider_ops' THEN
    v_record := NEW.group_id::text;
  ELSE
    v_record := NEW.id::text;
  END IF;
  PERFORM private.refresh_task_attention(NEW.tenant_id, o.id)
     FROM (
       SELECT t.id
         FROM public.mission_control_task_links AS l
         JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
        WHERE l.tenant_id = NEW.tenant_id AND l.record_type = v_kind AND l.record_id = v_record
          AND l.relationship IN ('recurring_invoice_case_opened', 'recurring_subscription_conflict',
                                 'recurring_resume_blocked', 'recurring_collection_changed',
                                 'recurring_pause_overran')
          AND t.status IN ('open', 'in_progress')
        ORDER BY t.id
     ) AS o;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.monthly_task_attention_changed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER monthly_task_attention_group
AFTER UPDATE OF commitment_status ON public.recurring_groups
FOR EACH ROW WHEN (OLD.commitment_status IS DISTINCT FROM NEW.commitment_status
  AND NEW.commitment_status NOT IN ('active', 'past_due'))
EXECUTE FUNCTION private.monthly_task_attention_changed();

CREATE TRIGGER monthly_task_attention_op
AFTER UPDATE OF status ON public.recurring_provider_ops
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status AND NEW.status = 'linked'
  AND NEW.request_kind IN ('pause_collection', 'resume_collection'))
EXECUTE FUNCTION private.monthly_task_attention_changed();

CREATE TRIGGER monthly_task_attention_case
AFTER UPDATE OF resolved_at ON public.recurring_invoice_cases
FOR EACH ROW WHEN (OLD.resolved_at IS NULL AND NEW.resolved_at IS NOT NULL)
EXECUTE FUNCTION private.monthly_task_attention_changed();

CREATE TRIGGER monthly_task_attention_task
AFTER UPDATE OF status, urgency ON public.mission_control_tasks
FOR EACH ROW WHEN (NEW.issue_type IN ('recurring_reconciliation', 'recurring_retry_fired',
                                       'recurring_skip_paid', 'recurring_pause_paid',
                                       'recurring_subscription_conflict', 'recurring_resume_blocked',
                                       'recurring_collection_changed', 'recurring_pause_overran'))
EXECUTE FUNCTION private.monthly_task_attention_changed();

CREATE TRIGGER monthly_task_attention_link
AFTER INSERT ON public.mission_control_task_links
FOR EACH ROW WHEN (NEW.relationship IN ('recurring_invoice_case_opened', 'recurring_subscription_conflict',
                                         'recurring_resume_blocked', 'recurring_collection_changed',
                                         'recurring_pause_overran'))
EXECUTE FUNCTION private.monthly_task_attention_changed();

CREATE INDEX mission_control_monthly_links_by_record
  ON public.mission_control_task_links (tenant_id, record_type, record_id, task_id)
  WHERE relationship IN ('recurring_invoice_case_opened', 'recurring_subscription_conflict',
                         'recurring_resume_blocked', 'recurring_collection_changed',
                         'recurring_pause_overran');

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred', 'payment_unmatched',
                            'payment_refund_review', 'payment_dispute',
                            'recurring_request_unconfirmed', 'receipt_answer_missing',
                            'recurring_reconciliation', 'recurring_retry_fired',
                            'recurring_skip_paid', 'recurring_pause_paid',
                            'recurring_subscription_conflict', 'recurring_resume_blocked',
                            'recurring_collection_changed', 'recurring_pause_overran')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

GRANT SELECT (id, tenant_id, task_id, dedupe_key, issue_type, status, last_seen_at),
      UPDATE (status, resolved_at, dismissed_at, updated_at)
   ON public.mission_control_attention_items TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.mission_control_attention_items
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
GRANT UPDATE (dismissed_at, dismissed_reason, updated_at) ON public.mission_control_tasks TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.close_monthly_follow_up(
  p_tenant uuid, p_item uuid, p_last_seen_at timestamptz, p_outcome text, p_reason text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_item record;
  v_op record;
  v_seen timestamptz;
  v_now timestamptz;
  v_dismissed boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_reason := pg_catalog.btrim(p_reason);
  v_dismissed := p_outcome = 'dismissed';

  IF p_item IS NULL OR p_last_seen_at IS NULL OR (p_outcome IN ('in_place', 'not_in_place', 'dismissed')) IS NOT TRUE THEN
    RAISE EXCEPTION 'monthly_follow_up_input_invalid' USING ERRCODE = '22023';
  END IF;

  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'monthly_follow_up_reason_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.task_id, a.dedupe_key, a.issue_type
    INTO v_item
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_item
     AND a.issue_type IN ('recurring_request_unconfirmed',
                          'recurring_reconciliation', 'recurring_retry_fired',
                          'recurring_skip_paid', 'recurring_pause_paid',
                          'recurring_subscription_conflict', 'recurring_resume_blocked',
                          'recurring_collection_changed', 'recurring_pause_overran');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'monthly_follow_up_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_item.issue_type = 'recurring_request_unconfirmed' THEN
    PERFORM FROM public.recurring_groups AS g
      WHERE g.tenant_id = v_ctx.tenant_id
        AND g.id = (SELECT x.group_id FROM public.recurring_provider_ops AS x
                     WHERE x.tenant_id = v_ctx.tenant_id
                       AND x.id = pg_catalog.split_part(v_item.dedupe_key, ':', 2)::uuid)
        FOR NO KEY UPDATE;

    SELECT o.id, o.group_id, o.request_kind, o.status
      INTO STRICT v_op
      FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.id = pg_catalog.split_part(v_item.dedupe_key, ':', 2)::uuid
       FOR NO KEY UPDATE;
  ELSIF NOT v_dismissed THEN
    RAISE EXCEPTION 'monthly_follow_up_outcome_invalid' USING ERRCODE = '22023';
  ELSE
    SELECT NULL::uuid AS id, NULL::uuid AS group_id, NULL::text AS request_kind, NULL::text AS status INTO v_op;
    PERFORM FROM public.mission_control_tasks AS t
      WHERE t.tenant_id = v_ctx.tenant_id
        AND t.id = v_item.task_id
        FOR NO KEY UPDATE;
  END IF;

  SELECT a.last_seen_at
    INTO v_seen
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_item
     AND a.status = 'open'
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_closed', 'item_id', v_item.id, 'task_id', v_item.task_id);
  END IF;

  IF v_seen <> p_last_seen_at THEN
    RAISE EXCEPTION 'monthly_follow_up_changed' USING ERRCODE = '40001';
  END IF;

  IF NOT v_dismissed THEN
    IF NOT (v_op.status IN ('parked', 'dead_letter')
            OR (v_op.status = 'refused' AND v_op.request_kind = 'cancel_subscription')) THEN
      RAISE EXCEPTION 'monthly_request_moved' USING ERRCODE = '40001';
    END IF;

    IF NOT p_outcome = ANY (private.monthly_request_answers(v_op.request_kind)) THEN
      RAISE EXCEPTION 'monthly_request_still_collects' USING ERRCODE = '55000';
    END IF;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.mission_control_attention_items AS a
     SET status = CASE WHEN v_dismissed THEN 'dismissed' ELSE 'resolved' END,
         dismissed_at = CASE WHEN v_dismissed THEN v_now END,
         resolved_at = CASE WHEN v_dismissed THEN NULL ELSE v_now END,
         updated_at = v_now
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = v_item.id;

  UPDATE public.mission_control_tasks AS t
     SET status = CASE WHEN v_dismissed THEN 'dismissed' ELSE 'completed' END,
         dismissed_at = CASE WHEN v_dismissed THEN v_now END,
         dismissed_reason = CASE WHEN v_dismissed THEN v_reason END,
         completed_at = CASE WHEN v_dismissed THEN NULL ELSE v_now END,
         updated_at = v_now
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = v_item.task_id
     AND t.status IN ('open', 'in_progress');

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id,
    CASE WHEN v_dismissed THEN 'monthly_gift_follow_up_dismissed' ELSE 'monthly_gift_request_settled' END,
    'mission_control_task', v_item.task_id::text,
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'item_id', v_item.id,
      'issue_type', v_item.issue_type,
      'outcome', p_outcome,
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'group_id', v_op.group_id,
      'request_id', v_op.id,
      'request_kind', v_op.request_kind,
      'request_status', v_op.status)));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_dismissed THEN 'dismissed' ELSE 'settled' END,
    'item_id', v_item.id, 'task_id', v_item.task_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.close_monthly_follow_up(uuid, uuid, timestamptz, text, text)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.close_monthly_follow_up(uuid, uuid, timestamptz, text, text) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.close_monthly_follow_up(
  p_tenant uuid, p_item uuid, p_last_seen_at timestamptz, p_outcome text, p_reason text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.close_monthly_follow_up(p_tenant, p_item, p_last_seen_at, p_outcome, p_reason);
END;
$$;

REVOKE ALL ON FUNCTION public.close_monthly_follow_up(uuid, uuid, timestamptz, text, text)
  FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION public.close_monthly_follow_up(uuid, uuid, timestamptz, text, text) TO authenticated;

UPDATE public.mission_control_attention_items AS a
   SET details = a.details || pg_catalog.jsonb_build_object(
         'answers', private.monthly_request_answers(o.request_kind))
  FROM public.recurring_provider_ops AS o
 WHERE a.tenant_id = o.tenant_id
   AND a.dedupe_key = 'recurring-request:' || o.id::text
   AND a.issue_type = 'recurring_request_unconfirmed'
   AND a.status = 'open';

DO $backfill$
DECLARE
  work record;
BEGIN
  FOR work IN
    SELECT t.tenant_id, t.id FROM public.mission_control_tasks AS t
     WHERE t.created_by_kind = 'system' AND t.status IN ('open', 'in_progress')
       AND t.issue_type IN ('recurring_reconciliation', 'recurring_retry_fired',
                            'recurring_skip_paid', 'recurring_pause_paid',
                            'recurring_subscription_conflict', 'recurring_resume_blocked',
                            'recurring_collection_changed', 'recurring_pause_overran')
     ORDER BY t.issue_type = 'recurring_resume_blocked' DESC, t.tenant_id, t.id
  LOOP
    PERFORM private.refresh_task_attention(work.tenant_id, work.id);
  END LOOP;
END $backfill$;

UPDATE public.mission_control_attention_items AS a
   SET last_seen_at = a.first_seen_at
 WHERE a.dedupe_key LIKE 'task-attention:%'
   AND a.issue_type IN ('recurring_reconciliation', 'recurring_retry_fired',
                        'recurring_skip_paid', 'recurring_pause_paid',
                        'recurring_subscription_conflict', 'recurring_resume_blocked',
                        'recurring_collection_changed', 'recurring_pause_overran');

NOTIFY pgrst, 'reload schema';

COMMIT;
