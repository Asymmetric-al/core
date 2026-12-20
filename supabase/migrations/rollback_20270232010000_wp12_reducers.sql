-- Down for 20270232010000_wp12_reducers.sql. First halt new subscriptions,
-- further charges and provider retries. Drain deliveries and workers, reconcile
-- all collections with the provider, then stop routing. These checks cannot see
-- payments whose events have not arrived. After any collection, repair forward.
-- Restores the contract's raising bodies and the payment-outcome body
-- of 20270160010000, then removes the helpers and the column grant.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.stripe_connect_events, public.recurring_invoices,
  public.recurring_provider_ops IN SHARE MODE;
DO $guard$
BEGIN
  IF pg_catalog.row_security_active('public.stripe_connect_events'::regclass)
     OR pg_catalog.row_security_active('public.recurring_invoices'::regclass)
     OR pg_catalog.row_security_active('public.recurring_provider_ops'::regclass) THEN
    RAISE EXCEPTION 'Rollback requires visibility of every tenant''s monthly invoices, operations and payment events.'
      USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.recurring_invoices
     WHERE paid_cents > 0 OR donation_id IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Monthly payments have been collected. Keep the reducers and repair forward.'
      USING ERRCODE = '55000';
  END IF;

  -- Delivery can precede subscription linking, and fetching the payments can
  -- fail before apply_invoice runs. A terminal worker status is not clearance.
  IF EXISTS (
    SELECT FROM public.stripe_connect_events e
     WHERE (e.event_type = 'invoice.paid'
            AND e.raw_payload #>> '{data,object,parent,subscription_details,subscription}' IS NOT NULL
            AND e.raw_payload #> '{data,object,amount_paid}' IS DISTINCT FROM '0'::jsonb)
        OR (e.event_type = 'payment_intent.succeeded'
            AND e.raw_payload #> '{data,object,amount_received}' IS DISTINCT FROM '0'::jsonb
            AND e.raw_payload #>> '{data,object,payment_details,order_reference}' ~ '^in_[A-Za-z0-9]+$')
  ) OR EXISTS (
    -- A success or deferred reversal can name the checkout PaymentIntent
    -- without an invoice reference, even before the invoice event arrives.
    SELECT FROM public.recurring_provider_ops op
    JOIN public.stripe_connect_events e
      ON e.tenant_id = op.tenant_id AND e.provider_account_id = op.provider_account_id
     AND e.livemode = op.livemode
     AND op.res_payload ->> 'pi_id' = CASE
       WHEN e.event_type = 'payment_intent.succeeded' THEN e.raw_payload #>> '{data,object,id}'
       WHEN e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%'
         OR e.event_type LIKE 'charge.dispute.%' THEN e.raw_payload #>> '{data,object,payment_intent}'
     END
    WHERE op.request_kind = 'create_subscription'
  ) THEN
    RAISE EXCEPTION 'Stored payment events require monthly reconciliation. Keep the reducers and repair forward.'
      USING ERRCODE = '55000';
  END IF;
END;
$guard$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.apply_invoice(p_tenant_id uuid, p_event uuid, p_attempt integer, p_payments jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_subscription_state(p_tenant_id uuid, p_event uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant, 'contributions.use_provider_actions');
  RAISE EXCEPTION 'not built yet' USING ERRCODE = '0A000';
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_payment_outcome(
  p_tenant_id uuid,
  p_event_id uuid,
  p_attempt integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_event RECORD;
  v_found BOOLEAN;
  v_account RECORD;
  v_now TIMESTAMPTZ;
  v_result JSONB;
  v_case_id UUID;
  v_task_id UUID;
  abandoned record; proof jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The worker entry runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode, e.provider_account_id,
         e.event_created_at, e.raw_payload, e.processing_status, e.process_attempts,
         e.max_attempts, e.lease_expires_at, e.processing_outcome
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment event with this id in the entered tenant.';
  END IF;

  SELECT a.id, a.sync_lease_event_id
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.provider_account_id = v_event.provider_account_id
     AND a.livemode = v_event.livemode
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment provider account for this event in the entered tenant.';
  END IF;

  IF p_attempt IS DISTINCT FROM v_event.process_attempts THEN
    RAISE EXCEPTION 'stale_attempt'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format('Attempt %s is not the current attempt %s.', p_attempt, v_event.process_attempts);
  END IF;

  IF (v_event.processing_status = 'processed' OR (v_event.processing_status='dead_letter' AND v_event.processing_outcome->>'outcome'='operation_contradiction'))
     AND (v_event.processing_outcome ->> 'attempt') = p_attempt::TEXT THEN
    RETURN v_event.processing_outcome
      || pg_catalog.jsonb_build_object(
           'replayed', true,
           'event_id', p_event_id,
           'tenant_id', tenant_guard.current_tenant_id()
         );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF (v_event.processing_status = 'processing'
      AND v_event.lease_expires_at > v_now
      AND v_account.sync_lease_event_id = p_event_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost'
      USING ERRCODE = '55000',
            DETAIL = 'The attempt no longer holds a live event lease and its account''s sync lease.';
  END IF;

  IF v_event.event_type='payment_intent.succeeded' THEN
    proof:=private.parked_payment_proof(p_tenant_id,p_event_id,v_event.provider_account_id,v_event.livemode);
    IF proof IS NOT NULL AND (proof->>'amount_received')::bigint>0 THEN
      SELECT r.source_donation_id,d.legal_entity_id INTO abandoned FROM public.parked_provider_resolutions r
      JOIN public.donations d ON d.tenant_id=r.tenant_id AND d.id=r.source_donation_id
      JOIN public.donation_saga_outbox o ON o.tenant_id=r.tenant_id AND o.id=r.item_id AND o.request_kind='create_payment'
      WHERE r.tenant_id=p_tenant_id AND r.item_kind='operation' AND r.outcome='abandoned'
        AND r.provider_account_ref=v_event.provider_account_id AND r.livemode=v_event.livemode
        AND ((r.item_id::text=proof#>>'{metadata,asym_operation}' AND r.source_donation_id::text=proof#>>'{metadata,asym_intake}')
          OR r.payment_object_id=proof->>'id')
      LIMIT 1;
      IF FOUND THEN
        SELECT c.id INTO v_case_id FROM public.parked_provider_resolutions r
          JOIN public.payment_event_cases c ON c.tenant_id=r.tenant_id AND c.id=r.item_id AND c.kind='operation_contradiction'
          JOIN public.stripe_connect_events prev ON prev.tenant_id=r.tenant_id AND prev.id=r.evidence_event_id
         WHERE r.tenant_id=p_tenant_id AND r.item_kind='event_case' AND r.outcome='adopted'
           AND r.source_donation_id=abandoned.source_donation_id AND r.payment_object_id=proof->>'id'
           AND r.provider_account_ref=v_event.provider_account_id AND r.livemode=v_event.livemode
           AND prev.raw_payload#>'{data,object,amount_received}'=proof->'amount_received'
           AND prev.raw_payload#>'{data,object,currency}'=proof->'currency';
        IF NOT FOUND THEN
          INSERT INTO public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id)
          VALUES(p_tenant_id,'operation_contradiction',p_event_id,proof->>'id',abandoned.source_donation_id,abandoned.legal_entity_id)
          ON CONFLICT (tenant_id,donation_id) WHERE kind='operation_contradiction' AND resolved_at IS NULL DO NOTHING
          RETURNING id INTO v_case_id;
          IF v_case_id IS NULL THEN
            SELECT c.id INTO STRICT v_case_id FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id
             AND c.donation_id=abandoned.source_donation_id AND c.kind='operation_contradiction' AND c.resolved_at IS NULL;
          END IF;
        END IF;
        v_result:=pg_catalog.jsonb_build_object('outcome','operation_contradiction','case_id',v_case_id,'attempt',p_attempt);
        UPDATE public.stripe_connect_events e SET processing_status='dead_letter',dead_letter_at=v_now,lease_expires_at=NULL,
         processing_outcome=v_result,updated_at=v_now WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id;
        UPDATE public.payment_provider_accounts a SET sync_lease_event_id=NULL,sync_lease_expires_at=NULL,updated_at=v_now
         WHERE a.tenant_id=p_tenant_id AND a.id=v_account.id;
        RETURN v_result;
      END IF;
    END IF;
  END IF;

  v_result := tenant_guard.money_apply_payment_event(p_event_id);

  IF (v_result ->> 'outcome') = 'unmatched' THEN
    IF v_event.process_attempts < v_event.max_attempts THEN
      v_now := pg_catalog.clock_timestamp();

      UPDATE public.stripe_connect_events
         SET processing_status = 'failed',
             failed_at = v_now,
             lease_expires_at = NULL,
             next_attempt_at = v_now + pg_catalog.make_interval(secs => 60),
             last_error_code = 'unmatched',
             last_error_message = COALESCE(v_result ->> 'reason', 'unmatched'),
             processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
             updated_at = v_now
       WHERE tenant_id = p_tenant_id
         AND id = p_event_id;

      UPDATE public.payment_provider_accounts
         SET sync_lease_event_id = NULL,
             sync_lease_expires_at = NULL,
             updated_at = v_now
       WHERE tenant_id = p_tenant_id
         AND id = v_account.id
         AND sync_lease_event_id = p_event_id;

      RETURN v_result
        || pg_catalog.jsonb_build_object(
             'attempt', p_attempt,
             'replayed', false,
             'event_id', p_event_id,
             'tenant_id', tenant_guard.current_tenant_id()
           );
    END IF;

    INSERT INTO public.payment_event_cases (tenant_id, kind, event_id, payment_object_id)
    VALUES (p_tenant_id, 'unmatched_payment', p_event_id, v_result ->> 'payment_object_id')
    RETURNING id INTO v_case_id;

    INSERT INTO public.mission_control_tasks (
      tenant_id,
      title,
      description,
      status,
      urgency,
      source_module,
      issue_type,
      created_by_kind
    )
    VALUES (
      p_tenant_id,
      'Unmatched payment parked',
      pg_catalog.format(
        'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s matched no intake or request after attempt %s of %s (%s). Case %s holds it; no money row was changed.',
        p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
        v_event.livemode, v_result ->> 'payment_object_id', v_event.process_attempts,
        v_event.max_attempts, v_result ->> 'reason', v_case_id
      ),
      'open',
      'high',
      'payments',
      'payment_unmatched',
      'system'
    )
    RETURNING id INTO v_task_id;

    INSERT INTO public.mission_control_task_links (
      tenant_id,
      task_id,
      record_type,
      record_id,
      relationship,
      metadata
    )
    VALUES (
      p_tenant_id,
      v_task_id,
      'payment_event_case',
      v_case_id::TEXT,
      'payment_event_case_opened',
      pg_catalog.jsonb_build_object(
        'kind', 'unmatched_payment',
        'event_id', p_event_id,
        'payment_object_id', v_result ->> 'payment_object_id',
        'reason', v_result ->> 'reason'
      )
    );

    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'parked',
      'reason', v_result ->> 'reason',
      'effect', v_result ->> 'effect',
      'payment_object_id', v_result ->> 'payment_object_id',
      'case_id', v_case_id,
      'task_id', v_task_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.stripe_connect_events
     SET processing_status = 'processed',
         processed_at = v_now,
         lease_expires_at = NULL,
         processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
         updated_at = v_now
   WHERE id = p_event_id;

  UPDATE public.payment_provider_accounts
     SET sync_lease_event_id = NULL,
         sync_lease_expires_at = NULL,
         updated_at = v_now
   WHERE id = v_account.id;

  RETURN v_result
    || pg_catalog.jsonb_build_object(
         'attempt', p_attempt,
         'replayed', false,
         'event_id', p_event_id,
         'tenant_id', tenant_guard.current_tenant_id()
       );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.recurring_case(uuid, uuid, uuid, text, bigint, bigint, text);
DROP FUNCTION private.recurring_gift(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb);
DROP FUNCTION private.recurring_giver(uuid, uuid, text);
DROP FUNCTION private.recurring_leg(uuid, text, boolean, text);
DROP FUNCTION private.recurring_event_close(uuid, uuid, integer, jsonb);
DROP FUNCTION private.recurring_event_open(uuid, uuid, integer);

REVOKE INSERT (is_recurring) ON public.donations FROM tenant_guard;

COMMIT;
