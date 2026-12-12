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
-- The preceding five migrations build the parent indexes concurrently.
-- Attach the indexes and replace the keys under short DDL locks. NOT VALID
-- enforces new writes immediately. The next migration checks existing rows
-- after this transaction releases the locks. A failed validation requires
-- reconciliation of existing references before rerunning the validation.
-- Down: rollback_20270152010000_batch_tenant_keys.sql removes the attached
-- indexes with their constraints. Reapply all five builds before another Up.

BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.staged_gifts
  ADD CONSTRAINT staged_gifts_tenant_id_id_key
  UNIQUE USING INDEX staged_gifts_tenant_id_id_key;
ALTER TABLE public.contribution_operation_batches
  ADD CONSTRAINT contribution_operation_batches_tenant_id_id_key
  UNIQUE USING INDEX contribution_operation_batches_tenant_id_id_key;
ALTER TABLE public.contribution_operation_audit_events
  ADD CONSTRAINT contribution_operation_audit_events_tenant_id_id_key
  UNIQUE USING INDEX contribution_operation_audit_events_tenant_id_id_key;
ALTER TABLE public.mission_control_tasks
  ADD CONSTRAINT mission_control_tasks_tenant_id_id_key
  UNIQUE USING INDEX mission_control_tasks_tenant_id_id_key;
ALTER TABLE public.email_send_logs
  ADD CONSTRAINT email_send_logs_tenant_id_id_key
  UNIQUE USING INDEX email_send_logs_tenant_id_id_key;

ALTER TABLE public.contribution_operation_batch_items
  DROP CONSTRAINT contribution_operation_batch_items_batch_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_donation_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_staged_gift_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_item_operation_audit_event_id_fkey,
  DROP CONSTRAINT contribution_operation_batch_items_task_id_fkey,
  ADD CONSTRAINT contribution_operation_batch_items_batch_id_fkey
    FOREIGN KEY (tenant_id, batch_id)
    REFERENCES public.contribution_operation_batches (tenant_id, id)
    ON DELETE CASCADE NOT VALID,
  ADD CONSTRAINT contribution_operation_batch_items_donation_id_fkey
    FOREIGN KEY (tenant_id, donation_id)
    REFERENCES public.donations (tenant_id, id)
    ON DELETE SET NULL (donation_id) NOT VALID,
  ADD CONSTRAINT contribution_operation_batch_items_staged_gift_id_fkey
    FOREIGN KEY (tenant_id, staged_gift_id)
    REFERENCES public.staged_gifts (tenant_id, id)
    ON DELETE SET NULL (staged_gift_id) NOT VALID,
  ADD CONSTRAINT contribution_operation_batch_item_operation_audit_event_id_fkey
    FOREIGN KEY (tenant_id, operation_audit_event_id)
    REFERENCES public.contribution_operation_audit_events (tenant_id, id)
    ON DELETE SET NULL (operation_audit_event_id) NOT VALID,
  ADD CONSTRAINT contribution_operation_batch_items_task_id_fkey
    FOREIGN KEY (tenant_id, task_id)
    REFERENCES public.mission_control_tasks (tenant_id, id)
    ON DELETE SET NULL (task_id) NOT VALID;

ALTER TABLE public.contribution_operation_batches
  DROP CONSTRAINT contribution_operation_batches_activity_audit_event_id_fkey,
  ADD CONSTRAINT contribution_operation_batches_activity_audit_event_id_fkey
    FOREIGN KEY (tenant_id, activity_audit_event_id)
    REFERENCES public.contribution_operation_audit_events (tenant_id, id)
    ON DELETE SET NULL (activity_audit_event_id) NOT VALID;

ALTER TABLE public.contribution_operation_audit_events
  DROP CONSTRAINT contribution_operation_audit_events_donor_id_fkey,
  ADD CONSTRAINT contribution_operation_audit_events_donor_id_fkey
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id)
    ON DELETE SET NULL (donor_id) NOT VALID;

ALTER TABLE public.contribution_notification_events
  DROP CONSTRAINT contribution_notification_events_email_send_log_id_fkey,
  ADD CONSTRAINT contribution_notification_events_email_send_log_id_fkey
    FOREIGN KEY (tenant_id, email_send_log_id)
    REFERENCES public.email_send_logs (tenant_id, id)
    ON DELETE SET NULL (email_send_log_id) NOT VALID;

ALTER TABLE public.follower_requests
  DROP CONSTRAINT follower_requests_donor_id_fkey,
  ADD CONSTRAINT follower_requests_donor_id_fkey
    FOREIGN KEY (tenant_id, donor_id)
    REFERENCES public.donors (tenant_id, id) NOT VALID;

ALTER TABLE public.support_bulk_move_operations
  DROP CONSTRAINT support_bulk_move_operations_retry_of_fkey,
  ADD CONSTRAINT support_bulk_move_operations_retry_of_fkey
    FOREIGN KEY (tenant_id, retry_of)
    REFERENCES public.support_bulk_move_operations (tenant_id, id)
    ON DELETE SET NULL (retry_of) NOT VALID;

COMMIT;
