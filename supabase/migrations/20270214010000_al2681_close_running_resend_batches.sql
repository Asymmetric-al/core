-- Give every running resend_receipt contribution batch an end state, in
-- every organization (AL-2681 / AL-2671). The batch route now records and
-- queues a bulk receipt resend in one call of
-- public.request_receipt_resends on the caller's session, and the
-- /process step that advanced a stored batch is gone, so nothing in this
-- build would ever finish such a batch.
--
-- For each such batch: items still 'pending' become 'skipped' with
-- skip_reason 'batch_closed' (never claimed, so no receipt went out);
-- items still 'running' become 'failed' with error_code 'outcome_unknown',
-- because a processor may have sent the receipt. No follow-up task is
-- opened: a receipt copy moves no money, and the item's text tells staff
-- to check the gift's receipt status. Items already succeeded, skipped or
-- failed are untouched. The batch becomes 'cancelled', its counts are
-- recomputed from its items, and finished_at and cancelled_at are set. An
-- immediate batch left running has no items and ends with zero counts.
-- Batches that are not running are untouched.
--
-- Rows only: no table, column, policy, function, grant or index changes.
--
-- Locks for this transaction: ROW EXCLUSIVE on
-- public.contribution_operation_batches and
-- public.contribution_operation_batch_items, only for the rows named above
-- (0 rows in seed/fixture). Neither is in LARGE_TABLES
-- (scripts/lib/migration-locks.mjs).
--
-- Row triggers: public.contribution_operation_batches and
-- public.contribution_operation_batch_items have none.
--
-- A batch processor of the previous release that is running while this
-- migration commits can still write a result for an item it had claimed.
-- A background batch made before promotion is finished by its creator
-- sending the same confirmation again: the command finds it by its stored
-- confirmation token and continues its pending items. Release this only
-- when the check of 20270213010000 reads 0. A batch made in the release
-- window whose claimed item never finished stays 'running' and shows in
-- the check below; running this body again closes it.
--
-- Recovery (20270214010000):
--   Read-only check (expected: 0):
-- Check begins
-- SELECT count(*) FROM public.contribution_operation_batches WHERE status = 'running';
-- Check ends
--
-- Down begins
--   -- No statement. Closed batches stay closed: reopening one would let a
--   -- processor restart it and send its receipts again.
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
DECLARE
  v_text CONSTANT text := 'This receipt batch was closed while this receipt was being sent, so whether it went out is unknown. Check the gift''s receipt status before sending again.';
  v_batch_count integer := 0;
  v_item_count integer := 0;
BEGIN
  SELECT count(DISTINCT b.id),
         count(i.id) FILTER (WHERE i.status IN ('pending', 'running'))
    INTO v_batch_count, v_item_count
    FROM public.contribution_operation_batches AS b
    LEFT JOIN public.contribution_operation_batch_items AS i
      ON i.tenant_id = b.tenant_id
     AND i.batch_id = b.id
   WHERE b.status = 'running'
     AND b.operation = 'resend_receipt';

  UPDATE public.contribution_operation_batch_items AS i
     SET status = 'failed',
         error_code = 'outcome_unknown',
         error_message = v_text,
         processed_at = now(),
         updated_at = now()
    FROM public.contribution_operation_batches AS b
   WHERE b.tenant_id = i.tenant_id
     AND b.id = i.batch_id
     AND b.status = 'running'
     AND b.operation = 'resend_receipt'
     AND i.status = 'running';

  UPDATE public.contribution_operation_batch_items AS i
     SET status = 'skipped',
         skip_reason = 'batch_closed',
         processed_at = now(),
         updated_at = now()
    FROM public.contribution_operation_batches AS b
   WHERE b.tenant_id = i.tenant_id
     AND b.id = i.batch_id
     AND b.status = 'running'
     AND b.operation = 'resend_receipt'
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
     AND b.operation = 'resend_receipt';

  RAISE NOTICE 'Closed % running receipt resend batch(es) and ended % open item(s) (AL-2681).',
    v_batch_count,
    v_item_count;
END;
$$;

COMMIT;
