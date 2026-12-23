-- AL-3339 / ISM-30. A delayed subscription event can confirm a stop
-- after disconnection has parked the request. Resolve only that unused
-- request at tenant closure. Existing rows need no backfill.
-- The platform command holds the tenant lock. No changes to grants,
-- command results, provider leases or the binding's control state.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('private.require_settled_recurring_gifts()'::regprocedure)
--   LIKE '%binding_disconnected%' AND NOT has_function_privilege(
--     'authenticated', 'private.require_settled_recurring_gifts()', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: run rollback_20270311100000_al3339_ism30_confirmed_stop.sql
-- as the migrating role. Completed closures and retired work stay final.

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

  -- A renewed budget can reset attempts and the send window. Only an
  -- untouched operation has no result history (including prior_attempts).
  -- The applied event, current leg and frozen request must all agree.
  UPDATE public.recurring_provider_ops o
     SET status='abandoned', parked_at=NULL, park_reason=NULL, updated_at=clock_timestamp()
    FROM public.recurring_groups g
    JOIN public.recurring_cohorts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
      AND (c.binding_id,c.provider_account_id,c.livemode)=(g.binding_id,g.provider_account_id,g.livemode)
    JOIN public.payment_account_bindings b ON b.tenant_id=g.tenant_id AND b.id=g.binding_id
      AND (b.legal_entity_id,b.provider_account_ref,b.livemode)=(g.legal_entity_id,g.provider_account_id,g.livemode)
    JOIN public.recurring_execution_legs l ON l.tenant_id=c.tenant_id AND l.cohort_id=c.id
      AND (l.provider_account_id,l.livemode)=(c.provider_account_id,c.livemode)
   WHERE o.tenant_id=NEW.id AND o.tenant_id=g.tenant_id AND o.group_id=g.id AND o.cohort_id=c.id
     AND (o.binding_id,o.provider_account_id,o.livemode)=(c.binding_id,c.provider_account_id,c.livemode)
     AND NOT o.livemode AND b.status='disconnected' AND c.ctrl_state='control_lost'
     AND o.request_kind='cancel_subscription' AND o.idem_key='rec:'||g.id||':cancel'
     AND o.status='parked' AND o.park_reason='binding_disconnected' AND o.parked_at IS NOT NULL
     AND NOT o.unknown_out AND o.attempts=0 AND o.sent_at IS NULL AND o.send_deadline IS NULL
     AND o.lease_at IS NULL AND o.res_payload IS NULL AND o.last_error IS NULL AND o.obj_id IS NULL
     AND g.commitment_status='cancelled' AND g.cancel_at IS NOT NULL AND g.ended_at IS NOT NULL
     AND g.ended_reason=g.cancel_kind||'_cancelled'
     AND l.is_current AND l.p_status='canceled' AND l.sub_id IS NOT NULL
     AND o.key_digest IS NOT NULL AND o.req_params @> '{"invoice_now":false,"prorate":false}'
     AND o.req_digest=encode(sha256(convert_to(o.req_params::text,'UTF8')),'hex')
     AND ((g.cancel_kind='donor' AND o.req_params->>'sub_id'=l.sub_id AND NOT o.req_params ? 'subscription')
       OR (g.cancel_kind='staff' AND o.req_params->>'subscription'=l.sub_id AND NOT o.req_params ? 'sub_id'))
     AND EXISTS (
       SELECT FROM public.stripe_connect_events e
        WHERE e.tenant_id=l.tenant_id AND e.provider_account_id=l.provider_account_id AND e.livemode=l.livemode
          AND e.event_type IN ('customer.subscription.updated','customer.subscription.deleted')
          AND e.event_created_at=l.last_event_at AND e.processing_status='processed' AND e.processed_at IS NOT NULL
          AND e.processing_outcome @> jsonb_build_object('outcome','applied','group_id',g.id,
                'status','cancelled','p_status','canceled','attempt',e.process_attempts)
          AND e.raw_payload @> jsonb_build_object('id',e.stripe_event_id,'type',e.event_type,
                'account',e.provider_account_id,'livemode',e.livemode)
          AND (e.raw_payload #> '{data,object}') @> jsonb_build_object(
                'object','subscription','id',l.sub_id,'status','canceled')
     )
     -- Reconciliation preserves the stored p_status and timestamp. A
     -- conflict with this cancellation therefore leaves the applied event
     -- above intact. Only a later confirmed cancellation settles the tie.
     AND NOT EXISTS (
       SELECT FROM public.stripe_connect_events x
        WHERE x.tenant_id=l.tenant_id AND x.provider_account_id=l.provider_account_id AND x.livemode=l.livemode
          AND x.event_type IN ('customer.subscription.updated','customer.subscription.deleted')
          AND x.event_created_at=l.last_event_at AND x.processing_status='processed'
          AND x.raw_payload #>> '{data,object,id}'=l.sub_id
          AND x.processing_outcome @> jsonb_build_object(
                'outcome','reconciliation','group_id',g.id,'p_status','canceled')
     );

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
