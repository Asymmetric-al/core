-- AL-3338. Show the reason an automatic restart is blocked in Follow-ups.
-- The link names the held pause, even when no resume operation was queued.
-- Only the cohort holding that pause can supply the quarantine status.
-- A change into or out of quarantine can leave the task description
-- unchanged. Refresh its open Follow-up directly from the held pause.
-- Grants: docs/security/function-execute-grants/al-3338-quarantined-resume-follow-up.md.
--
-- Recovery. This transaction runs again unchanged. The following read-only
-- check returns true after it commits.
-- Check begins
-- SELECT EXISTS (SELECT FROM pg_catalog.pg_trigger
--   WHERE tgrelid = 'public.recurring_cohorts'::regclass
--     AND tgname = 'monthly_resume_attention_reason')
--   AND EXISTS (SELECT FROM pg_catalog.pg_trigger
--   WHERE tgrelid = 'public.recurring_provider_ops'::regclass
--     AND tgname = 'monthly_resume_attention_refusal');
-- Check ends
--
-- Down: rollback_20270357366572_al3338_quarantined_resume_follow_up.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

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
  restart_reason text;
  refusal_reasons constant text[] := ARRAY['card_missing', 'card_expired', 'collection_changed',
                                           'subscription_inactive', 'account_disconnected', 'cohort_quarantined'];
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
             WHEN 'recurring_resume_blocked' THEN g.commitment_status IN ('active', 'past_due') AND held.id IS NOT NULL
             WHEN 'recurring_collection_changed' THEN g.commitment_status NOT IN ('cancelled', 'not_started')
             WHEN 'recurring_subscription_conflict' THEN g.commitment_status NOT IN ('cancelled', 'not_started')
             ELSE true END,
           CASE WHEN held.id IS NOT NULL THEN COALESCE((
             SELECT CASE
                      WHEN o.unknown_out THEN 'outcome_unknown'
                      WHEN held.ctrl_state = 'quarantined' AND (o.status = 'parked'
                        OR (o.req_params ? 'pause_op' AND (o.status = 'retry_wait'
                          OR o.last_error IN ('account_disconnected', 'cohort_quarantined',
                                              'subscription_unread', 'lease_budget_spent', 'invoice_draft', 'invoice_awaited'))))
                        THEN 'cohort_quarantined'
                      ELSE 'provider_refusal'
                    END
               FROM public.recurring_provider_ops AS o
               JOIN public.recurring_provider_ops AS paused ON paused.tenant_id = o.tenant_id
                AND paused.id = private.recurring_held_pause(p_tenant, held.id)
              WHERE o.tenant_id = p_tenant AND o.cohort_id = held.id
                AND o.request_kind = 'resume_collection' AND o.cohort_seq > paused.cohort_seq
                AND (NOT o.req_params ? 'pause_op' OR o.req_params ->> 'pause_op' = l.metadata ->> 'key')
                AND (o.status IN ('refused', 'dead_letter', 'parked')
                     OR (o.status IN ('queued', 'sending', 'retry_wait') AND
                         (o.unknown_out OR (o.req_params ? 'pause_op' AND o.last_error IS NOT NULL))))
              -- Only a retained refusal predates the claim. A retry that
              -- was not sent has a new answer, even on a reused row.
              ORDER BY o.unknown_out DESC,
                       CASE WHEN o.status IN ('queued', 'sending') AND NOT o.unknown_out
                                 AND o.last_error = ANY (refusal_reasons)
                            THEN (o.res_payload ->> 'prior_refusal_at')::timestamptz
                            ELSE o.updated_at END DESC NULLS LAST, o.cohort_seq DESC LIMIT 1
           ), CASE WHEN held.ctrl_state = 'quarantined' THEN 'cohort_quarantined' END) END
      INTO commitment, applies, restart_reason
      FROM public.mission_control_task_links AS l
      LEFT JOIN public.recurring_invoice_cases AS c ON c.tenant_id = p_tenant AND l.record_type = 'recurring_invoice_case'
       AND c.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
      LEFT JOIN public.recurring_invoices AS i ON i.tenant_id = p_tenant AND i.id = c.inv_row_id
      JOIN public.recurring_groups AS g ON g.tenant_id = p_tenant
       AND g.id = CASE WHEN l.record_type = 'recurring_invoice_case' THEN i.group_id
                       WHEN l.record_type = 'recurring_group' AND pg_catalog.pg_input_is_valid(l.record_id, 'uuid')
                       THEN l.record_id::uuid END
      LEFT JOIN public.recurring_cohorts AS held ON t.issue_type = 'recurring_resume_blocked'
       AND held.tenant_id = p_tenant AND held.group_id = g.id
       AND private.recurring_held_pause(p_tenant, held.id)::text = l.metadata ->> 'key'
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
      WHEN 'recurring_resume_blocked' THEN CASE restart_reason
        WHEN 'outcome_unknown' THEN
          'The payment provider did not confirm whether this monthly gift restarted. Check the subscription with the payment provider before trying again.'
        WHEN 'cohort_quarantined' THEN
          'This monthly gift is quarantined. Core cannot restart it automatically. Review the gift and check the subscription with the payment provider.'
        ELSE 'A paused monthly gift could not start again. Check the card and the subscription with the payment provider.' END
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

CREATE OR REPLACE FUNCTION private.monthly_task_attention_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_kind text := 'recurring_group';
  v_record text;
  v_cohort uuid;
BEGIN
  IF TG_TABLE_NAME = 'mission_control_tasks' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'mission_control_task_links' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.task_id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'recurring_cohorts' OR TG_NAME = 'monthly_resume_attention_refusal' THEN
    IF TG_TABLE_NAME = 'recurring_cohorts' THEN
      v_cohort := NEW.id;
    ELSE
      v_cohort := NEW.cohort_id;
    END IF;
    -- The same group may have other cohorts. Only the linked pause changed.
    PERFORM private.refresh_task_attention(NEW.tenant_id, l.task_id)
       FROM public.mission_control_task_links AS l
       JOIN public.mission_control_attention_items AS a
         ON a.tenant_id = l.tenant_id AND a.task_id = l.task_id
        AND a.dedupe_key = 'task-attention:' || l.task_id AND a.status = 'open'
      WHERE l.tenant_id = NEW.tenant_id AND l.record_type = 'recurring_group'
        AND l.record_id = NEW.group_id::text AND l.relationship = 'recurring_resume_blocked'
        AND l.metadata ->> 'key' = private.recurring_held_pause(NEW.tenant_id, v_cohort)::text
      ORDER BY l.task_id;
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

-- A pause check locks the cohort, updates the task, then writes its next
-- check time. Let it finish before trigger installation blocks that write.
LOCK TABLE public.recurring_cohorts IN EXCLUSIVE MODE;

CREATE OR REPLACE TRIGGER monthly_resume_attention_reason
AFTER UPDATE OF ctrl_state ON public.recurring_cohorts
FOR EACH ROW WHEN ((OLD.ctrl_state = 'quarantined') IS DISTINCT FROM (NEW.ctrl_state = 'quarantined'))
EXECUTE FUNCTION private.monthly_task_attention_changed();

-- A retry can replace a card refusal or settle an unknown outcome while
-- waiting for an invoice. Neither needs a new task link.
CREATE OR REPLACE TRIGGER monthly_resume_attention_refusal
AFTER UPDATE OF status, unknown_out, last_error ON public.recurring_provider_ops
FOR EACH ROW WHEN (NEW.request_kind = 'resume_collection' AND
  ((NEW.status IN ('refused', 'dead_letter', 'parked') AND OLD.status IS DISTINCT FROM NEW.status)
    OR OLD.last_error IS DISTINCT FROM NEW.last_error
    OR OLD.unknown_out IS DISTINCT FROM NEW.unknown_out))
EXECUTE FUNCTION private.monthly_task_attention_changed();

-- Let writers using the previous projection finish before the backfill
-- takes its snapshot. New links use the new projection after commit.
LOCK TABLE public.mission_control_task_links IN SHARE MODE;

-- Refresh only open items tied to the current held pause. Changed summaries
-- get a new last_seen_at, so an answer to earlier guidance cannot close them.
DO $refresh$
BEGIN
  PERFORM private.refresh_task_attention(a.tenant_id, a.task_id)
    FROM public.mission_control_attention_items AS a
    JOIN public.mission_control_task_links AS l ON l.tenant_id = a.tenant_id AND l.task_id = a.task_id
     AND l.record_type = 'recurring_group' AND l.relationship = 'recurring_resume_blocked'
    JOIN public.recurring_cohorts AS c ON c.tenant_id = l.tenant_id
     AND c.group_id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
     AND private.recurring_held_pause(c.tenant_id, c.id)::text = l.metadata ->> 'key'
   WHERE a.issue_type = 'recurring_resume_blocked' AND a.status = 'open'
     AND a.dedupe_key = 'task-attention:' || a.task_id
   ORDER BY a.tenant_id, a.task_id;
END
$refresh$;

COMMIT;
