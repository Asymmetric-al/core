-- AL-2681 WP8c2. Deferred payment tasks own the work. The existing staff
-- list carries only a safe instruction and, when readable, the donation id.
-- Build both indexes first (SHARE on links and attention). Triggers take
-- SHARE ROW EXCLUSIVE on tasks, links, gift_disputes and donations through
-- reconciliation of existing deferred work. Install the donation trigger last.
-- Change the read policy last (ACCESS EXCLUSIVE on attention).
-- 5s bounds lock acquisition, not the scan. Down: roll forward with corrected
-- projections, retaining the finance restriction and all staff decisions.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.refresh_deferred_payment_attention(
  p_tenant uuid, p_task uuid, p_reopened boolean DEFAULT false
)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = '' AS $$
DECLARE
  t public.mission_control_tasks%ROWTYPE;
  kept uuid;
  hidden boolean;
  instruction text;
  intake uuid;
  gift uuid;
  link jsonb;
  dispute text;
  dispute_note text;
  confirmed boolean;
  reinstated boolean;
  refund_note text;
  issue text;
  seen timestamptz := clock_timestamp();
BEGIN
  -- An unmatched task can also come from a different payment flow. Only
  -- project the canonical system work linked by the deferred event writer.
  SELECT * INTO t FROM public.mission_control_tasks AS task
   WHERE task.tenant_id = p_tenant AND task.id = p_task
     AND task.source_module = 'payments' AND task.created_by_kind = 'system'
     AND task.issue_type IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute')
     AND EXISTS (
       SELECT 1 FROM public.mission_control_task_links AS l
        WHERE l.tenant_id = p_tenant AND l.task_id = p_task
          AND l.record_type = 'stripe_connect_event' AND l.relationship = 'payment_event_deferred'
     )
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  -- Earlier items may have a different dedupe key. Reuse the oldest open
  -- item, never resurrect dismissed or suppressed work, and retain history.
  SELECT (array_agg(a.id ORDER BY a.first_seen_at, a.id) FILTER (WHERE a.status = 'open'))[1],
         coalesce(bool_or(a.status IN ('dismissed','suppressed')), false)
    INTO kept, hidden
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = p_tenant AND a.task_id = p_task AND a.issue_type <> 'crm_post_failed';

  hidden := hidden OR t.status NOT IN ('open','in_progress');
  UPDATE public.mission_control_attention_items AS a
     SET status = 'resolved', resolved_at = seen, updated_at = seen
   WHERE a.tenant_id = p_tenant AND a.task_id = p_task AND a.status = 'open'
     AND a.issue_type <> 'crm_post_failed' AND (hidden OR a.id IS DISTINCT FROM kept);
  IF hidden THEN RETURN; END IF;

  -- A pending intake can already have a dispute. Only expose its id when
  -- /contributions/{id} can read it (isCountedIntake).
  SELECT d.id, CASE WHEN d.intake_format = 'legacy_header'
    OR d.status IN ('processing','completed','failed','refunded') THEN d.id END
    INTO intake, gift
    FROM public.mission_control_task_links AS l
    JOIN public.donations AS d ON d.tenant_id = l.tenant_id
     AND d.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
   WHERE l.tenant_id = p_tenant AND l.task_id = p_task
     AND l.record_type = 'donation' AND l.relationship = 'payment_event_deferred'
   ORDER BY l.created_at, l.id LIMIT 1;
  link := CASE WHEN gift IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('contributionId',gift) END;

  -- The last accepted event owns the fact. Its current task differs from
  -- historical links after grouping or splitting. Never use delivery order,
  -- a requested provider status or the task description as a dispute outcome.
  IF intake IS NOT NULL THEN
    SELECT c.status INTO dispute
      FROM public.gift_disputes AS c
      JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.last_event_id
     WHERE c.tenant_id = p_tenant AND c.donation_id = intake
       AND e.processing_outcome->>'task_id' = p_task::text;

    -- A first failure (even after pending) returned no funds. Charge events
    -- record only the net observation. If a credit nets against another
    -- refund before posting, check the accepted debit for this refund id.
    -- Look for a successful member of the processed charge that created
    -- this refund, or an individual debit (possibly after a pending event).
    SELECT bool_or(f.state = 'confirmed'),
           bool_or(CASE
             WHEN f.state <> 'failed' THEN false
             WHEN f.posted OR o.effect_kind = 'refund_failed' THEN true
             WHEN e.event_type = 'charge.refunded' AND f.first_event_id <> f.last_event_id THEN
               EXISTS (
                 SELECT 1 FROM public.stripe_connect_events AS initial
                  WHERE initial.tenant_id = f.tenant_id AND initial.id = f.first_event_id
                    AND initial.event_type = 'charge.refunded' AND initial.processing_status = 'processed'
                    AND initial.raw_payload#>'{data,object,refunds,data}' @>
                      jsonb_build_array(jsonb_build_object('id',f.refund_id,'status','succeeded'))
               ) OR EXISTS (
                 SELECT 1 FROM public.payment_observations AS debit
                 JOIN public.stripe_connect_events AS prior
                   ON prior.tenant_id = debit.tenant_id AND prior.id = debit.event_id
                  WHERE debit.tenant_id = f.tenant_id AND debit.donation_id = f.donation_id
                    AND debit.effect_kind = 'refund_confirmed'
                    AND prior.raw_payload#>>'{data,object,id}' = f.refund_id
               )
             ELSE false
           END)
      INTO confirmed, reinstated
      FROM private.gift_refunds AS f
      JOIN public.stripe_connect_events AS e ON e.tenant_id = f.tenant_id AND e.id = f.last_event_id
      LEFT JOIN public.payment_observations AS o ON o.tenant_id = f.tenant_id
       AND o.donation_id = f.donation_id AND o.event_id = f.last_event_id
     WHERE f.tenant_id = p_tenant AND f.donation_id = intake
       AND e.processing_outcome->>'task_id' = p_task::text;
  END IF;

  -- Compose only fixed instructions. The underlying task type still owns
  -- posting eligibility. A live deadline leads the staff list until closure.
  issue := t.issue_type;
  refund_note := CASE
    WHEN confirmed AND reinstated THEN
      'Confirmed refunds and reinstated funds after a refund failed. Review the gift balance and posting status.'
    WHEN confirmed THEN
      'Confirmed refund. Review the remaining gift balance and posting status.'
    WHEN reinstated THEN
      'Reinstated funds after a refund failed. Review the gift balance.'
    WHEN t.issue_type = 'payment_refund_review' THEN
      'Review the refund, gift balance and posting status.'
  END;
  dispute_note := CASE dispute
    WHEN 'warning' THEN 'Dispute warning. Check the response deadline with the payment administrator.'
    WHEN 'open' THEN 'Payment dispute open. Check the response deadline and the reserved gift balance.'
    WHEN 'lost' THEN 'Payment dispute lost. Review the gift balance and posting status.'
    WHEN 'won' THEN 'Payment dispute won. Verify the gift balance.'
    WHEN 'closed' THEN 'Payment dispute closed. Check the gift balance and posting status.'
  END;

  IF t.issue_type = 'payment_unmatched' THEN
    instruction := 'Ask a payment administrator to check parked payments in Contributions. If taken outside Core, no correction is needed. Investigate any missing Core gift.';
  ELSE
    IF t.description LIKE 'Automatic checks ended.%' THEN
      refund_note := concat_ws(' ', 'Automatic checks ended. Review the signed payment event and the gift before posting.', refund_note);
    END IF;
    IF dispute IN ('warning','open') THEN
      issue := 'payment_dispute';
      instruction := concat_ws(' ',dispute_note,refund_note);
    ELSE
      instruction := coalesce(nullif(concat_ws(' ',refund_note,dispute_note),''),
        'Core is checking a refund or dispute. Review the signed event before posting.');
    END IF;
  END IF;

  IF kept IS NULL THEN
    -- Only an explicit reopening can reactivate this projection's own
    -- resolved row. Keep its identity and first-seen time across grouping.
    INSERT INTO public.mission_control_attention_items AS prior
      (tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at)
    VALUES (p_tenant, p_task, 'deferred-payment:' || p_task, issue, t.urgency,
            instruction, link, t.created_at, seen)
    ON CONFLICT (tenant_id, dedupe_key) DO UPDATE
       SET status = 'open', resolved_at = NULL, issue_type = excluded.issue_type,
           urgency = excluded.urgency, summary = excluded.summary, details = excluded.details,
           last_seen_at = seen, updated_at = seen
     WHERE p_reopened AND prior.task_id = p_task AND prior.status = 'resolved';
  ELSE
    UPDATE public.mission_control_attention_items AS a
       SET issue_type = issue, urgency = t.urgency, summary = instruction,
           details = link, last_seen_at = seen, updated_at = seen
     WHERE a.tenant_id = p_tenant AND a.task_id = p_task AND a.id = kept AND a.status = 'open'
       AND (a.issue_type, a.urgency, a.summary, a.details)
           IS DISTINCT FROM (issue, t.urgency, instruction, link);
  END IF;
END $$;

-- The guard has no write grant on attention. Only these triggers can invoke
-- the projection on its behalf, using the changed row's tenant and links.
CREATE FUNCTION private.deferred_payment_attention_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = '' AS $$
DECLARE
  kind text;
  target text;
BEGIN
  IF TG_TABLE_NAME = 'mission_control_tasks' THEN
    PERFORM private.refresh_deferred_payment_attention(
      NEW.tenant_id, NEW.id, OLD.status = 'completed' AND NEW.status IN ('open','in_progress')
    );
  ELSIF TG_TABLE_NAME = 'mission_control_task_links' THEN
    PERFORM private.refresh_deferred_payment_attention(NEW.tenant_id, NEW.task_id);
  ELSE
    IF TG_TABLE_NAME = 'gift_disputes' THEN
      IF TG_OP = 'UPDATE' AND (OLD.status, OLD.last_event_id)
         IS NOT DISTINCT FROM (NEW.status, NEW.last_event_id) THEN RETURN NEW; END IF;
      kind := 'stripe_connect_event';
      target := NEW.last_event_id::text;
    ELSE
      kind := 'donation';
      target := NEW.id::text;
    END IF;
    PERFORM private.refresh_deferred_payment_attention(l.tenant_id, l.task_id)
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
     WHERE l.tenant_id = NEW.tenant_id AND l.record_type = kind AND l.record_id = target
       AND l.relationship = 'payment_event_deferred' AND t.status IN ('open','in_progress')
     ORDER BY l.task_id;
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION private.refresh_deferred_payment_attention(uuid,uuid,boolean),
  private.deferred_payment_attention_changed() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Neither the task-id index nor the other flows' partial indexes can serve
-- a reverse lookup from one donation or one accepted dispute event.
CREATE INDEX mission_control_deferred_links_by_record
  ON public.mission_control_task_links (tenant_id, record_type, record_id, task_id)
  WHERE relationship = 'payment_event_deferred';

CREATE INDEX mission_control_attention_by_task
  ON public.mission_control_attention_items (tenant_id, task_id) WHERE task_id IS NOT NULL;

CREATE TRIGGER deferred_payment_attention_task
AFTER UPDATE OF status, urgency, issue_type, description ON public.mission_control_tasks
FOR EACH ROW WHEN (NEW.source_module = 'payments')
EXECUTE FUNCTION private.deferred_payment_attention_changed();

-- The event link follows task creation. A donation can attach later.
CREATE TRIGGER deferred_payment_attention_link
AFTER INSERT ON public.mission_control_task_links
FOR EACH ROW WHEN (NEW.relationship = 'payment_event_deferred'
                   AND NEW.record_type IN ('stripe_connect_event','donation'))
EXECUTE FUNCTION private.deferred_payment_attention_changed();

-- Mixed work can settle without any task write. A later observation may
-- move the same dispute to a new task even when the status is unchanged.
CREATE TRIGGER deferred_payment_attention_dispute
AFTER INSERT OR UPDATE OF status, last_event_id ON public.gift_disputes
FOR EACH ROW EXECUTE FUNCTION private.deferred_payment_attention_changed();

-- The success worker need not touch the task again. Refresh in either
-- direction only when contribution detail visibility actually changes.
CREATE TRIGGER deferred_payment_attention_readable
AFTER UPDATE OF status, intake_format ON public.donations
FOR EACH ROW WHEN (
  (OLD.intake_format = 'legacy_header' OR OLD.status IN ('processing','completed','failed','refunded'))
  IS DISTINCT FROM
  (NEW.intake_format = 'legacy_header' OR NEW.status IN ('processing','completed','failed','refunded'))
)
EXECUTE FUNCTION private.deferred_payment_attention_changed();

-- Include work opened before deployment and close old open projections for
-- already completed tasks. No task, event, or financial record is rewritten.
DO $backfill$
BEGIN
  PERFORM private.refresh_deferred_payment_attention(t.tenant_id, t.id)
    FROM (SELECT DISTINCT tenant_id,task_id FROM public.mission_control_task_links
           WHERE relationship = 'payment_event_deferred' AND record_type = 'stripe_connect_event') AS l
    JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
   WHERE t.source_module = 'payments' AND t.created_by_kind = 'system'
     AND t.issue_type IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute')
     AND (t.status IN ('open','in_progress') OR EXISTS (
       SELECT 1 FROM public.mission_control_attention_items AS a
        WHERE a.tenant_id = t.tenant_id AND a.task_id = t.id AND a.status = 'open'
     ));
END $backfill$;

-- All staff still see ordinary follow-ups. Use the finance review capability
-- even on a direct table read. This grants no provider actions or raw task access.
ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections'))));
COMMIT;
