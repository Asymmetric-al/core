-- AL-2681 WP8c2. The finance policy and change triggers are already live.
-- Reconcile in task order after releasing the trigger installation locks.
-- The helper locks and rereads each task. Concurrent decisions survive and
-- a retry reuses the same attention rows. No donation row is changed.
-- Down: retain the finance history. Correct the projection forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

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
     ))
   ORDER BY t.tenant_id, t.id;
END $backfill$;
COMMIT;
