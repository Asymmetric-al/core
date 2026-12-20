-- Rollback of 20270261010000_al3339_ism31_task_attention.sql.
-- Delete the projected rows before restoring the 20270170010000 policy,
-- which would show payment account instructions to every staff member.
-- No task, binding, gift or dispatch row is touched.

BEGIN;

SET LOCAL lock_timeout = '5s';

-- Stop every projection writer before deleting its rows. Follow the same
-- lock order as the forward migration, including mixed receipt batches.
DROP TRIGGER task_attention_binding ON public.payment_account_bindings;
DROP TRIGGER task_attention_receipt_resend ON public.workflow_dispatch_requests;
LOCK TABLE public.mission_control_tasks IN ACCESS EXCLUSIVE MODE NOWAIT;
DROP TRIGGER task_attention_task ON public.mission_control_tasks;
DROP TRIGGER task_attention_link ON public.mission_control_task_links;

DELETE FROM public.mission_control_attention_items
 WHERE dedupe_key LIKE 'task-attention:%';

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections'))));

DROP INDEX public.mission_control_task_attention_links_by_record;
DROP FUNCTION private.task_attention_changed();
DROP FUNCTION private.refresh_task_attention(uuid, uuid);

COMMIT;
