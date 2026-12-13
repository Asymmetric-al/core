-- Rollback for 20270152010000_batch_tenant_keys.sql (and 20270152020000_validate_batch_tenant_keys.sql)
-- Puts back each single-column key under its own name with its old delete
-- action (and the retry key's plain SET NULL), then drops the five parent
-- UNIQUE constraints the composite keys used. Dropping those five UNIQUE
-- constraints also drops the five underlying indexes built by
-- 20270152000100 through 20270152000500, so reapplying via `supabase db push`
-- requires reverting all seven ledger versions (20270152000100,
-- 20270152000200, 20270152000300, 20270152000400, 20270152000500,
-- 20270152010000, and 20270152020000), not only 20270152010000 and
-- 20270152020000 (otherwise 20270152010000 fails with SQLSTATE 42704 because
-- the parent indexes no longer exist). One transaction, so no committed state
-- has two keys from one table to one parent (PGRST201). It touches no data.
-- Each key ADD scans its child under SHARE ROW EXCLUSIVE on child and parent.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.support_bulk_move_operations
  DROP CONSTRAINT support_bulk_move_operations_retry_of_fkey,
  ADD CONSTRAINT support_bulk_move_operations_retry_of_fkey
    FOREIGN KEY (tenant_id, retry_of)
    REFERENCES public.support_bulk_move_operations (tenant_id, id)
    ON DELETE SET NULL;

ALTER TABLE public.follower_requests
  DROP CONSTRAINT follower_requests_donor_id_fkey,
  ADD CONSTRAINT follower_requests_donor_id_fkey
    FOREIGN KEY (donor_id) REFERENCES public.donors (id);

ALTER TABLE public.contribution_notification_events
  DROP CONSTRAINT contribution_notification_events_email_send_log_id_fkey,
  ADD CONSTRAINT contribution_notification_events_email_send_log_id_fkey
    FOREIGN KEY (email_send_log_id) REFERENCES public.email_send_logs (id)
    ON DELETE SET NULL;

ALTER TABLE public.contribution_operation_audit_events
  DROP CONSTRAINT contribution_operation_audit_events_donor_id_fkey,
  ADD CONSTRAINT contribution_operation_audit_events_donor_id_fkey
    FOREIGN KEY (donor_id) REFERENCES public.donors (id)
    ON DELETE SET NULL;

ALTER TABLE public.contribution_operation_batches
  DROP CONSTRAINT contribution_operation_batches_activity_audit_event_id_fkey,
  ADD CONSTRAINT contribution_operation_batches_activity_audit_event_id_fkey
    FOREIGN KEY (activity_audit_event_id)
    REFERENCES public.contribution_operation_audit_events (id)
    ON DELETE SET NULL;

ALTER TABLE public.contribution_operation_batch_items
  DROP CONSTRAINT contribution_operation_batch_items_batch_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_donation_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_staged_gift_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_item_operation_audit_event_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_task_id_fkey,
  ADD CONSTRAINT contribution_operation_batch_items_batch_id_fkey
    FOREIGN KEY (batch_id) REFERENCES public.contribution_operation_batches (id)
    ON DELETE CASCADE,
  ADD CONSTRAINT contribution_operation_batch_items_donation_id_fkey
    FOREIGN KEY (donation_id) REFERENCES public.donations (id)
    ON DELETE SET NULL,
  ADD CONSTRAINT contribution_operation_batch_items_staged_gift_id_fkey
    FOREIGN KEY (staged_gift_id) REFERENCES public.staged_gifts (id)
    ON DELETE SET NULL,
  ADD CONSTRAINT contribution_operation_batch_item_operation_audit_event_id_fkey
    FOREIGN KEY (operation_audit_event_id)
    REFERENCES public.contribution_operation_audit_events (id)
    ON DELETE SET NULL,
  ADD CONSTRAINT contribution_operation_batch_items_task_id_fkey
    FOREIGN KEY (task_id) REFERENCES public.mission_control_tasks (id)
    ON DELETE SET NULL;

ALTER TABLE public.email_send_logs
  DROP CONSTRAINT email_send_logs_tenant_id_id_key;
ALTER TABLE public.mission_control_tasks
  DROP CONSTRAINT mission_control_tasks_tenant_id_id_key;
ALTER TABLE public.contribution_operation_audit_events
  DROP CONSTRAINT contribution_operation_audit_events_tenant_id_id_key;
ALTER TABLE public.contribution_operation_batches
  DROP CONSTRAINT contribution_operation_batches_tenant_id_id_key;
ALTER TABLE public.staged_gifts
  DROP CONSTRAINT staged_gifts_tenant_id_id_key;

COMMIT;
