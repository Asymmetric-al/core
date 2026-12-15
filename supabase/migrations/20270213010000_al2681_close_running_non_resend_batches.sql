-- Give every running contribution batch whose operation is not
-- resend_receipt an end state, in every organization (AL-2681 / AL-2671).
-- The batch API now accepts resend_receipt only: refund, donor relink and
-- posted-gift correction batches are no longer offered, and no build after
-- this one may act on one.
--
-- For each such batch: items still 'pending' become 'skipped' with
-- skip_reason 'batch_closed'; items still 'running' become 'failed' with
-- error_code 'outcome_unknown', because a refund may have moved money, and
-- each gets one Mission Control follow-up task in the batch's own
-- organization ("Resolve bulk contribution action failure", issue type
-- provider_failed, urgency critical, the Finance Operations queue, the batch
-- creator as creator and assignee, linked to the item's contribution),
-- written as the batch processor writes one. Items already succeeded,
-- skipped or failed are untouched. The batch becomes 'cancelled', its counts
-- are recomputed from its items, and finished_at and cancelled_at are set.
-- resend_receipt batches and batches that are not running are untouched.
--
-- Rows only: no table, column, policy, function, grant or index changes.
--
-- Locks for this transaction: ROW EXCLUSIVE on
-- public.contribution_operation_batches,
-- public.contribution_operation_batch_items, public.mission_control_queues,
-- public.mission_control_tasks, public.mission_control_task_links and
-- public.mission_control_task_events, only for the rows named above (0 rows
-- in seed/fixture). None of them is in LARGE_TABLES
-- (scripts/lib/migration-locks.mjs).
--
-- Row triggers:
--   - public.contribution_operation_batches and
--     public.contribution_operation_batch_items: none.
--   - public.mission_control_tasks: deferred_payment_attention_task fires only
--     on UPDATE WHEN (NEW.source_module = 'payments'); the tasks inserted here
--     are source_module 'contribution_operations'.
--   - public.mission_control_task_links: stamp_dead_letter_generation and
--     deferred_payment_attention_link fire only for relationship
--     'provider_request_dead_letter' or 'payment_event_deferred'; the links
--     inserted here have no relationship.
--
-- A batch processor of the previous release that is running while this
-- migration commits can still write a result for an item it had claimed.
--
-- Recovery (20270213010000):
--   Read-only check (expected: 0):
-- Check begins
-- SELECT count(*)
--   FROM public.contribution_operation_batches
--  WHERE status = 'running'
--    AND operation <> 'resend_receipt';
-- Check ends
--
-- Down begins
--   -- No statement. Closed batches stay closed: reopening one would let a
--   -- processor restart it. The follow-up tasks stay: each names an item
--   -- whose outcome is unknown and must be checked by a person.
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_text CONSTANT text := 'This bulk action was closed while this item was running, so whether its change was applied is unknown. Check the gift before acting on it.';
  v_batch_count integer := 0;
  v_item_count integer := 0;
  v_task_count integer := 0;
  v_item record;
  v_queue_id uuid;
  v_task_id uuid;
BEGIN
  SELECT count(DISTINCT b.id),
         count(i.id) FILTER (WHERE i.status IN ('pending', 'running')),
         count(i.id) FILTER (WHERE i.status = 'running')
    INTO v_batch_count, v_item_count, v_task_count
    FROM public.contribution_operation_batches AS b
    LEFT JOIN public.contribution_operation_batch_items AS i
      ON i.tenant_id = b.tenant_id
     AND i.batch_id = b.id
   WHERE b.status = 'running'
     AND b.operation <> 'resend_receipt';

  FOR v_item IN
    SELECT i.tenant_id,
           i.id,
           coalesce(i.donation_id, i.resource_id) AS contribution_id,
           b.created_by_profile_id
      FROM public.contribution_operation_batch_items AS i
      JOIN public.contribution_operation_batches AS b
        ON b.tenant_id = i.tenant_id
       AND b.id = i.batch_id
     WHERE b.status = 'running'
       AND b.operation <> 'resend_receipt'
       AND i.status = 'running'
     ORDER BY i.tenant_id, i.batch_id, i.record_index, i.id
       FOR UPDATE OF i
  LOOP
    INSERT INTO public.mission_control_queues (tenant_id, key, name, updated_at)
    VALUES (v_item.tenant_id, 'finance_operations', 'Finance Operations', now())
    ON CONFLICT (tenant_id, key) DO UPDATE
      SET name = EXCLUDED.name,
          updated_at = EXCLUDED.updated_at
    RETURNING id INTO v_queue_id;

    INSERT INTO public.mission_control_tasks
      (tenant_id, source_module, issue_type, title, description, urgency,
       assignee_profile_id, queue_id, due_at, created_by_profile_id,
       created_by_kind)
    VALUES
      (v_item.tenant_id, 'contribution_operations', 'provider_failed',
       'Resolve bulk contribution action failure', v_text, 'critical',
       v_item.created_by_profile_id, v_queue_id, NULL,
       v_item.created_by_profile_id,
       CASE WHEN v_item.created_by_profile_id IS NULL THEN 'system' ELSE 'human' END)
    RETURNING id INTO v_task_id;

    INSERT INTO public.mission_control_task_links
      (tenant_id, task_id, record_type, record_id, relationship, metadata)
    VALUES
      (v_item.tenant_id, v_task_id, 'contribution',
       coalesce(v_item.contribution_id::text, ''), NULL, '{}'::jsonb);

    INSERT INTO public.mission_control_task_events
      (tenant_id, task_id, actor_profile_id, event_type, details)
    VALUES
      (v_item.tenant_id, v_task_id, v_item.created_by_profile_id, 'created',
       jsonb_build_object(
         'type', 'created',
         'issueType', 'provider_failed',
         'urgency', 'critical',
         'linkedRecordCount', 1));

    UPDATE public.contribution_operation_batch_items
       SET status = 'failed',
           error_code = 'outcome_unknown',
           error_message = v_text,
           task_id = v_task_id,
           processed_at = now(),
           updated_at = now()
     WHERE tenant_id = v_item.tenant_id
       AND id = v_item.id;
  END LOOP;

  UPDATE public.contribution_operation_batch_items AS i
     SET status = 'skipped',
         skip_reason = 'batch_closed',
         processed_at = now(),
         updated_at = now()
    FROM public.contribution_operation_batches AS b
   WHERE b.tenant_id = i.tenant_id
     AND b.id = i.batch_id
     AND b.status = 'running'
     AND b.operation <> 'resend_receipt'
     AND i.status = 'pending';

  UPDATE public.contribution_operation_batches AS b
     SET status = 'cancelled',
         (processed_count, succeeded_count, skipped_count, failed_count,
          follow_up_task_count) = (
           SELECT count(*) FILTER (WHERE i.status IN ('succeeded', 'skipped', 'failed')),
                  count(*) FILTER (WHERE i.status = 'succeeded'),
                  count(*) FILTER (WHERE i.status = 'skipped'),
                  count(*) FILTER (WHERE i.status = 'failed'),
                  count(*) FILTER (WHERE i.status IN ('succeeded', 'skipped', 'failed')
                                     AND i.task_id IS NOT NULL)
             FROM public.contribution_operation_batch_items AS i
            WHERE i.tenant_id = b.tenant_id
              AND i.batch_id = b.id),
         finished_at = now(),
         cancelled_at = now()
   WHERE b.status = 'running'
     AND b.operation <> 'resend_receipt';

  RAISE NOTICE 'Closed % running non-resend contribution batch(es), ended % open item(s) and opened % follow-up task(s) (AL-2681).',
    v_batch_count,
    v_item_count,
    v_task_count;
END;
$$;

COMMIT;
