-- Down for 20270357363200_al2671_settle_monthly_requests.sql.
-- Removes the staff command and the items of the eight monthly kinds, before the
-- earlier policy, which would show them to every staff member, comes back. Tasks
-- keep their state: one that staff dismissed or settled stays closed, and its
-- row in public.audit_logs stays. Take the application back first, because its
-- Tasks page calls the command.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP FUNCTION public.close_monthly_follow_up(uuid, uuid, text, text);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.close_monthly_follow_up(uuid, uuid, text, text);
RESET ROLE;

DROP TRIGGER monthly_task_attention_group ON public.recurring_groups;
DROP TRIGGER monthly_task_attention_op ON public.recurring_provider_ops;
DROP TRIGGER monthly_task_attention_case ON public.recurring_invoice_cases;
DROP TRIGGER monthly_task_attention_task ON public.mission_control_tasks;
DROP TRIGGER monthly_task_attention_link ON public.mission_control_task_links;
DROP FUNCTION private.monthly_task_attention_changed();
DROP INDEX public.mission_control_monthly_links_by_record;

DELETE FROM public.mission_control_attention_items
 WHERE dedupe_key LIKE 'task-attention:%'
   AND issue_type IN ('recurring_reconciliation', 'recurring_retry_fired',
                      'recurring_skip_paid', 'recurring_pause_paid',
                      'recurring_subscription_conflict', 'recurring_resume_blocked',
                      'recurring_collection_changed', 'recurring_pause_overran');

CREATE OR REPLACE FUNCTION private.refresh_task_attention(p_tenant uuid, p_task uuid)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = '' AS $$
DECLARE
  t public.mission_control_tasks%ROWTYPE;
  applies boolean := false;
  instruction text;
  link jsonb := '{}'::jsonb;
  gift uuid;
  readable boolean;
  staged uuid;
  seen timestamptz := pg_catalog.clock_timestamp();
BEGIN
  -- The registry. Every other task kind is left to its own projection.
  SELECT * INTO t FROM public.mission_control_tasks AS task
   WHERE task.tenant_id = p_tenant AND task.id = p_task AND task.created_by_kind = 'system'
     AND ((task.source_module = 'payments'
           AND task.issue_type IN ('payment_account_disconnected','payment_account_restricted'))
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

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred', 'payment_unmatched',
                            'payment_refund_review', 'payment_dispute',
                            'recurring_request_unconfirmed', 'receipt_answer_missing')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

DROP POLICY tenant_guard_isolation ON public.mission_control_attention_items;
REVOKE SELECT (id, tenant_id, task_id, dedupe_key, issue_type, status),
       UPDATE (status, resolved_at, dismissed_at, updated_at)
    ON public.mission_control_attention_items FROM tenant_guard;
REVOKE UPDATE (dismissed_at, dismissed_reason, updated_at) ON public.mission_control_tasks FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
