-- LOCK-REVIEWED: issue=AL-2671 unique indexes on staged_gifts and email_send_logs and three other parents; before DDL, refuse writers and verify every index build and child scan has an empty input.
-- AL-2671: contribution batches, their audit trail, follower requests and
-- bulk-move retries can name a row only in their own organization.
--
-- Each key below joined two tenant tables on the referenced id alone, so a row
-- could name another organization's donation, staged gift, batch, audit event,
-- task, donor or email send log, and every writer (service_role included,
-- since a foreign key ignores row security and roles) was let through. Each
-- becomes (tenant_id, <column>) -> <parent>(tenant_id, id) under its old name,
-- so PostgREST's embeds by key name keep resolving and no table ever has two
-- keys to one parent (PGRST201). Delete actions are kept; a SET NULL key nulls
-- only its own column, since nulling tenant_id would break its NOT NULL.
--
-- support_bulk_move_operations_retry_of_fkey was already composite but nulled
-- tenant_id too, so deleting a retried operation failed with 23502; it is
-- rebuilt with SET NULL (retry_of).
--
-- Five parents gain the UNIQUE (tenant_id, id) a composite key references:
-- staged_gifts, contribution_operation_batches,
-- contribution_operation_audit_events, mission_control_tasks and
-- email_send_logs. Each ADD CONSTRAINT ... UNIQUE builds its index under
-- ACCESS EXCLUSIVE on its table; each foreign key ADD scans its child under
-- SHARE ROW EXCLUSIVE on the child and the parent. lock_timeout bounds
-- only the wait for each lock. Ordinary releases also run pending files,
-- so a rebuild cannot be inferred from the release path.
--
-- No child index is added: no product command deletes any of these parents
-- (contribution_operation_batch_items.batch_id already has
-- idx_contribution_batch_items_batch, and follower_requests.donor_id leads
-- follower_requests_donor_id_missionary_id_key).
--
-- Down: supabase/migrations/rollback_20270152010000_batch_tenant_keys.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

-- Exclude writes through COMMIT before checking emptiness. Readers can
-- continue during this check. Do not wait behind an active writer.
LOCK TABLE public.staged_gifts, public.contribution_operation_batches,
  public.contribution_operation_audit_events, public.mission_control_tasks,
  public.email_send_logs, public.contribution_operation_batch_items,
  public.contribution_notification_events, public.follower_requests,
  public.support_bulk_move_operations IN SHARE ROW EXCLUSIVE MODE NOWAIT;

DO $preflight$
BEGIN
  IF EXISTS (SELECT FROM public.staged_gifts)
    OR EXISTS (SELECT FROM public.contribution_operation_batches)
    OR EXISTS (SELECT FROM public.contribution_operation_audit_events)
    OR EXISTS (SELECT FROM public.mission_control_tasks)
    OR EXISTS (SELECT FROM public.email_send_logs)
    OR EXISTS (SELECT FROM public.contribution_operation_batch_items)
    OR EXISTS (SELECT FROM public.contribution_notification_events)
    OR EXISTS (SELECT FROM public.follower_requests)
    OR EXISTS (SELECT FROM public.support_bulk_move_operations)
  THEN
    RAISE EXCEPTION 'batch tenant keys require empty index and validation inputs'
      USING ERRCODE = '55000',
            HINT = 'Preserve the data. Stop the release and plan concurrent indexes and separate validation for this target.';
  END IF;
END;
$preflight$;

ALTER TABLE public.staged_gifts
  ADD CONSTRAINT staged_gifts_tenant_id_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.contribution_operation_batches
  ADD CONSTRAINT contribution_operation_batches_tenant_id_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.contribution_operation_audit_events
  ADD CONSTRAINT contribution_operation_audit_events_tenant_id_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.mission_control_tasks
  ADD CONSTRAINT mission_control_tasks_tenant_id_id_key UNIQUE (tenant_id, id);
ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_tenant_id_id_key UNIQUE (tenant_id, id);

ALTER TABLE public.contribution_operation_batch_items
  DROP CONSTRAINT contribution_operation_batch_items_batch_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_donation_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_staged_gift_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_item_operation_audit_event_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_task_id_fkey,
  ADD CONSTRAINT contribution_operation_batch_items_batch_id_fkey
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES public.contribution_operation_batches (tenant_id, id)
    ON DELETE CASCADE,
  ADD CONSTRAINT contribution_operation_batch_items_donation_id_fkey
    FOREIGN KEY (tenant_id, donation_id)
    REFERENCES public.donations (tenant_id, id)
    ON DELETE SET NULL (donation_id),
  ADD CONSTRAINT contribution_operation_batch_items_staged_gift_id_fkey
    FOREIGN KEY (tenant_id, staged_gift_id)
    REFERENCES public.staged_gifts (tenant_id, id)
    ON DELETE SET NULL (staged_gift_id),
  ADD CONSTRAINT contribution_operation_batch_item_operation_audit_event_id_fkey
    FOREIGN KEY (tenant_id, operation_audit_event_id)
    REFERENCES public.contribution_operation_audit_events (tenant_id, id)
    ON DELETE SET NULL (operation_audit_event_id),
  ADD CONSTRAINT contribution_operation_batch_items_task_id_fkey
    FOREIGN KEY (tenant_id, task_id)
    REFERENCES public.mission_control_tasks (tenant_id, id)
    ON DELETE SET NULL (task_id);

ALTER TABLE public.contribution_operation_batches
  DROP CONSTRAINT contribution_operation_batches_activity_audit_event_id_fkey,
  ADD CONSTRAINT contribution_operation_batches_activity_audit_event_id_fkey
    FOREIGN KEY (tenant_id, activity_audit_event_id)
    REFERENCES public.contribution_operation_audit_events (tenant_id, id)
    ON DELETE SET NULL (activity_audit_event_id);

ALTER TABLE public.contribution_operation_audit_events
  DROP CONSTRAINT contribution_operation_audit_events_donor_id_fkey,
  ADD CONSTRAINT contribution_operation_audit_events_donor_id_fkey
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id)
    ON DELETE SET NULL (donor_id);

ALTER TABLE public.contribution_notification_events
  DROP CONSTRAINT contribution_notification_events_email_send_log_id_fkey,
  ADD CONSTRAINT contribution_notification_events_email_send_log_id_fkey
    FOREIGN KEY (tenant_id, email_send_log_id)
    REFERENCES public.email_send_logs (tenant_id, id)
    ON DELETE SET NULL (email_send_log_id);

ALTER TABLE public.follower_requests
  DROP CONSTRAINT follower_requests_donor_id_fkey,
  ADD CONSTRAINT follower_requests_donor_id_fkey
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id);

ALTER TABLE public.support_bulk_move_operations
  DROP CONSTRAINT support_bulk_move_operations_retry_of_fkey,
  ADD CONSTRAINT support_bulk_move_operations_retry_of_fkey
    FOREIGN KEY (tenant_id, retry_of)
    REFERENCES public.support_bulk_move_operations (tenant_id, id)
    ON DELETE SET NULL (retry_of);

COMMIT;
