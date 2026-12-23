-- AL-3339 / ISM-30. Restore the WP12 tenant-close guard from 20270230010000.
-- Leave existing closed tenants and all provider-operation records intact.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION private.require_settled_recurring_gifts()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  -- Cancellation alone does not close an invoice. Retire only unsent or
  -- known failed suppression work for the exact invoice that can no longer retry.
  UPDATE public.recurring_provider_ops o
     SET status='abandoned',parked_at=NULL,park_reason=NULL,updated_at=clock_timestamp()
    FROM public.recurring_invoices i
    JOIN public.recurring_execution_legs l ON l.tenant_id=i.tenant_id AND l.id=i.leg_id
      AND l.provider_account_id=i.provider_account_id AND l.livemode=i.livemode
    JOIN public.recurring_cohorts c ON c.tenant_id=l.tenant_id AND c.id=l.cohort_id
      AND c.group_id=i.group_id AND c.provider_account_id=i.provider_account_id AND c.livemode=i.livemode
   WHERE o.tenant_id=NEW.id AND o.request_kind='disable_invoice_auto_advance'
     AND o.status IN ('queued','retry_wait','parked','dead_letter') AND NOT o.unknown_out AND o.lease_at IS NULL
     AND o.tenant_id=i.tenant_id AND o.group_id=i.group_id AND o.cohort_id=c.id AND o.binding_id=c.binding_id
     AND o.provider_account_id=i.provider_account_id AND o.livemode=i.livemode AND o.req_params->>'invoice_id'=i.invoice_id
     AND (i.invoice_status='void' OR (i.invoice_status='paid' AND i.paid_cents>=i.due_cents) OR (i.invoice_status='zero_due' AND i.due_cents=0));

  IF EXISTS (SELECT FROM public.recurring_groups g
              WHERE g.tenant_id = NEW.id AND g.commitment_status IN ('pending','active','past_due','stop_pending'))
     -- An unpaid subscription can outlive the local commitment. Check every
     -- linked leg, including a previous binding and an unknown provider state.
     OR EXISTS (SELECT FROM public.recurring_execution_legs l
                 WHERE l.tenant_id = NEW.id AND l.sub_id IS NOT NULL
                   AND (l.p_status IN ('canceled','incomplete_expired')) IS NOT TRUE)
     OR EXISTS (SELECT FROM public.recurring_provider_ops o
                 WHERE o.tenant_id = NEW.id AND
                   (o.unknown_out OR o.status IN ('queued','sending','retry_wait','parked','dead_letter')))
     OR EXISTS (SELECT FROM public.recurring_invoice_cases c
                 WHERE c.tenant_id = NEW.id AND c.resolved_at IS NULL)
     OR EXISTS (SELECT FROM public.recurring_invoices i
                 WHERE i.tenant_id = NEW.id AND
                   (i.invoice_status = 'reconciliation_needed'
                    OR (i.invoice_status IN ('draft','open','payment_failed') AND i.due_cents > i.paid_cents))) THEN
    RAISE EXCEPTION 'tenant_has_active_obligations' USING ERRCODE = '40001';
  END IF;
  RETURN NEW;
END;
$$;

COMMIT;
