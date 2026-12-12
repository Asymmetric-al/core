-- AL-2681 WP8c2. Deferred payment tasks own the work. The existing staff
-- list carries only a safe instruction and, when readable, the donation id.
-- Trigger creation takes SHARE ROW EXCLUSIVE on tasks and links through
-- backfill. Index creation takes SHARE on attention through backfill.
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
  gift uuid;
  link jsonb;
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

  -- Only the known states select copy. Never interpolate payment data,
  -- amounts, operator text or event metadata into the staff read.
  instruction := CASE
    WHEN t.issue_type = 'payment_unmatched' THEN
      'Ask a payment administrator to check parked payments in Contributions. If taken outside Core, no correction is needed. Investigate any missing Core gift.'
    WHEN t.description LIKE 'Automatic checks ended.%' THEN
      'Automatic checks ended. Review the signed payment event and the gift before posting.'
    WHEN t.description LIKE 'Confirmed refunds of %' THEN
      'Confirmed refunds and reinstated funds after a refund failed. Review the gift balance and posting status.'
    WHEN t.description LIKE 'Confirmed refund of %' THEN
      'Confirmed refund. Review the remaining gift balance and posting status.'
    WHEN t.description LIKE 'Reinstated %' THEN
      'Reinstated funds after a refund failed. Review the gift balance.'
    WHEN t.description LIKE 'Payment dispute warning.%' THEN
      'Dispute warning. Check the response deadline with the payment administrator.'
    WHEN t.description LIKE 'Payment dispute open.%' THEN
      'Payment dispute open. Check the response deadline and the reserved gift balance.'
    WHEN t.description LIKE 'Payment dispute lost.%' THEN
      'Payment dispute lost. Review the gift balance and posting status.'
    WHEN t.description LIKE 'Payment dispute won.%' THEN
      'Payment dispute won. Verify the restored gift balance.'
    WHEN t.description LIKE 'Payment dispute closed.%' THEN
      'Payment dispute closed. Check the gift balance and posting status.'
    WHEN t.issue_type = 'payment_refund_review' THEN
      'Review the refund, gift balance and posting status.'
    ELSE 'Core is checking a refund or dispute. Review the signed event before posting.'
  END;

  -- /contributions/{id} uses donations.id and isCountedIntake. A pending
  -- line-based intake has no contribution detail yet.
  SELECT d.id INTO gift
    FROM public.mission_control_task_links AS l
    JOIN public.donations AS d ON d.tenant_id = l.tenant_id
     AND d.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
   WHERE l.tenant_id = p_tenant AND l.task_id = p_task
     AND l.record_type = 'donation' AND l.relationship = 'payment_event_deferred'
     AND (d.intake_format = 'legacy_header' OR d.status IN ('processing','completed','failed','refunded'))
   ORDER BY l.created_at, l.id LIMIT 1;
  link := CASE WHEN gift IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('contributionId',gift) END;

  IF kept IS NULL THEN
    -- Only an explicit reopening can reactivate this projection's own
    -- resolved row. Keep its identity and first-seen time across grouping.
    INSERT INTO public.mission_control_attention_items AS prior
      (tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at)
    VALUES (p_tenant, p_task, 'deferred-payment:' || p_task, t.issue_type, t.urgency,
            instruction, link, t.created_at, seen)
    ON CONFLICT (tenant_id, dedupe_key) DO UPDATE
       SET status = 'open', resolved_at = NULL, issue_type = excluded.issue_type,
           urgency = excluded.urgency, summary = excluded.summary, details = excluded.details,
           last_seen_at = seen, updated_at = seen
     WHERE p_reopened AND prior.task_id = p_task AND prior.status = 'resolved';
  ELSE
    UPDATE public.mission_control_attention_items AS a
       SET issue_type = t.issue_type, urgency = t.urgency, summary = instruction,
           details = link, last_seen_at = seen, updated_at = seen
     WHERE a.tenant_id = p_tenant AND a.task_id = p_task AND a.id = kept AND a.status = 'open'
       AND (a.issue_type, a.urgency, a.summary, a.details)
           IS DISTINCT FROM (t.issue_type, t.urgency, instruction, link);
  END IF;
END $$;

-- The guard has no write grant on attention. Only these triggers can invoke
-- the projection on its behalf, using the tenant and task from the changed row.
CREATE FUNCTION private.deferred_payment_attention_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'mission_control_tasks' THEN
    PERFORM private.refresh_deferred_payment_attention(
      NEW.tenant_id, NEW.id, OLD.status = 'completed' AND NEW.status IN ('open','in_progress')
    );
  ELSE
    PERFORM private.refresh_deferred_payment_attention(NEW.tenant_id, NEW.task_id);
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION private.refresh_deferred_payment_attention(uuid,uuid,boolean),
  private.deferred_payment_attention_changed() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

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

-- Both reconciliation and the live trigger look up the same task across
-- prior keys. The existing indexes only cover dedupe key or list order.
CREATE INDEX mission_control_attention_by_task
  ON public.mission_control_attention_items (tenant_id, task_id) WHERE task_id IS NOT NULL;

-- Include work opened before deployment and close old open projections for
-- already completed tasks. No task, event, or financial record is rewritten.
DO $backfill$
BEGIN
  PERFORM private.refresh_deferred_payment_attention(t.tenant_id, t.id)
    FROM public.mission_control_tasks AS t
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
