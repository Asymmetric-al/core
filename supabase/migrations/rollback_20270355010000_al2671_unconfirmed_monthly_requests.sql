-- Rollback of 20270355010000_al2671_unconfirmed_monthly_requests.sql.
-- It stops the writers first, then deletes the tasks and Needs Attention items
-- they opened, before it restores the policy: the earlier policy would show
-- them to every staff member. A request that ended unconfirmed is again shown
-- only on its gift in Contributions. No request, gift or invoice changes.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER recurring_request_task_group ON public.recurring_groups;
DROP TRIGGER recurring_request_task_invoice ON public.recurring_invoices;
DROP TRIGGER recurring_request_task_asked ON public.recurring_provider_ops;
DROP TRIGGER recurring_request_task_ended ON public.recurring_provider_ops;

DELETE FROM public.mission_control_attention_items
 WHERE issue_type = 'recurring_request_unconfirmed';
DELETE FROM public.mission_control_tasks
 WHERE issue_type = 'recurring_request_unconfirmed' AND created_by_kind = 'system';

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

DROP FUNCTION private.recurring_request_task_changed();
DROP FUNCTION private.refresh_recurring_request_task(uuid, uuid, boolean);

COMMIT;
