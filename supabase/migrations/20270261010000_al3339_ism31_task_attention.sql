-- AL-3339 ISM-31. Live writers open payment account and receipt tasks that
-- no staff screen reads: Needs Attention (Tasks, Home, Contributions) lists
-- only public.mission_control_attention_items, and 20270170010000 projects
-- deferred payment work alone. This projects three more system task kinds,
-- each with fixed code-owned instructions and no copied task description:
--   payment_account_disconnected and payment_account_restricted
--     (tenant_guard.apply_account_event), read only by holders of
--     payments.manage_account, who act on Settings > Payments; and
--   receipt_failed (tenant_guard.request_receipt_resends), an ordinary
--     follow-up all staff read, as 20270170010000 keeps ordinary follow-ups,
--     linked to its contribution when Contributions can open it.
-- Only the event behind the current restriction needs a follow-up. A
-- disconnected account keeps its own work even after another account is
-- onboarded (ADR-0235). Queuing a later resend for the same gift ends a
-- receipt follow-up. Closing a task ends its follow-up in all three cases.
-- This projection never writes task, binding, gift or provider state.
-- Account drift stays unprojected: the binding moves only with the
-- account's own events, so tenant staff have no action to take on it.
-- Small tables only, plus a trigger on public.workflow_dispatch_requests and
-- public.payment_account_bindings. 5s bounds lock acquisition.
-- Down: rollback_20270261010000_al3339_ism31_task_attention.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.refresh_task_attention(p_tenant uuid, p_task uuid)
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

-- Only these triggers invoke the projection, with the changed row's tenant.
CREATE FUNCTION private.task_attention_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = '' AS $$
DECLARE
  kind text;
  target text;
BEGIN
  IF TG_TABLE_NAME = 'mission_control_tasks' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'mission_control_task_links' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.task_id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'payment_account_bindings' THEN
    kind := 'payment_account_binding';
    target := NEW.id::text;
  ELSE
    kind := 'contribution';
    target := NEW.context->>'donationId';
  END IF;
  PERFORM private.refresh_task_attention(NEW.tenant_id, affected.task_id)
    FROM (
      SELECT DISTINCT l.task_id
        FROM public.mission_control_task_links AS l
        JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
       WHERE l.tenant_id = NEW.tenant_id AND l.record_type = kind AND l.record_id = target
         AND l.relationship IN ('disconnected_binding','restricted_binding','bulk_action_failure')
         AND t.status IN ('open','in_progress')
       ORDER BY l.task_id
    ) AS affected;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION private.refresh_task_attention(uuid,uuid), private.task_attention_changed()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Account events update the binding first. A successful bulk resend can
-- write a dispatch before a later failure creates a task and its link.
CREATE TRIGGER task_attention_binding
AFTER UPDATE OF status ON public.payment_account_bindings
FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION private.task_attention_changed();

CREATE TRIGGER task_attention_receipt_resend
AFTER INSERT ON public.workflow_dispatch_requests
FOR EACH ROW WHEN (NEW.workflow_name = 'contributions/receipt-resend.requested')
EXECUTE FUNCTION private.task_attention_changed();

-- A failed item can also come first. Never wait on its task lock while
-- holding the dispatch lock that the next item may need.
LOCK TABLE public.mission_control_tasks IN SHARE ROW EXCLUSIVE MODE NOWAIT;

CREATE TRIGGER task_attention_task
AFTER UPDATE OF status, urgency ON public.mission_control_tasks
FOR EACH ROW WHEN (NEW.issue_type IN ('payment_account_disconnected','payment_account_restricted','receipt_failed'))
EXECUTE FUNCTION private.task_attention_changed();

CREATE INDEX mission_control_task_attention_links_by_record
  ON public.mission_control_task_links (tenant_id, record_type, record_id, task_id)
  WHERE relationship IN ('disconnected_binding','restricted_binding','bulk_action_failure');

-- The source link follows task creation.
CREATE TRIGGER task_attention_link
AFTER INSERT ON public.mission_control_task_links
FOR EACH ROW WHEN (NEW.relationship IN ('disconnected_binding','restricted_binding','bulk_action_failure'))
EXECUTE FUNCTION private.task_attention_changed();

-- Payment account work reaches only the staff who can act on it in Settings >
-- Payments. Receipt work stays an ordinary follow-up that all staff read.
ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

-- Project work already open, in tenant and task order.
DO $backfill$
DECLARE
  work record;
BEGIN
  FOR work IN
    SELECT t.tenant_id, t.id FROM public.mission_control_tasks AS t
     WHERE t.created_by_kind = 'system' AND t.status IN ('open','in_progress')
       AND t.issue_type IN ('payment_account_disconnected','payment_account_restricted','receipt_failed')
     ORDER BY t.tenant_id, t.id
  LOOP
    PERFORM private.refresh_task_attention(work.tenant_id, work.id);
  END LOOP;
END $backfill$;

COMMIT;
