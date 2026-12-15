-- AL-2681 WP8c. Reconciliation worker guards. A snapshot adoption refuses a
-- payment the provider reported canceled, and a deferred reversal event hides
-- its reversal from the comparison only while it has ordinary attempts left.
-- Replaces two private helpers whole; no table, index or row changes. Function
-- DDL locks catalog objects only.
-- Apply before the worker; the previous worker's calls still succeed, and the
-- previous route answers the new refusal with its generic 409.
-- Read-only committed check:
-- SELECT pg_catalog.pg_get_functiondef('private.parked_case_snapshot(uuid,uuid,text,boolean)'::regprocedure) LIKE '%PARKED_PAYMENT_CANCELED%';
-- Down: run rollback_20270203010000_al2681_reconciliation_worker_guards.sql. It
-- restores both previous bodies and keeps every case, resolution and audit row.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The provider object a reconciliation case listed, as adoption evidence. A
-- stored signed event for the same PaymentIntent must be used instead, and a
-- stored cancel for it refuses the adoption: the provider says the money was
-- never collected.
CREATE OR REPLACE FUNCTION private.parked_case_snapshot(p_tenant uuid,p_case uuid,p_account text,p_mode boolean)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE c record; o jsonb;
BEGIN
 SELECT x.kind,x.payment_object_id,x.provider_object INTO c FROM public.payment_event_cases x
  WHERE x.tenant_id=p_tenant AND x.id=p_case AND x.provenance='reconciliation' AND x.event_id IS NULL
    AND x.resolved_at IS NULL AND x.provider_account_ref=p_account AND x.livemode=p_mode;
 IF NOT FOUND OR c.kind NOT IN ('unmatched_payment','amount_mismatch','effect_missing_in_core') THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;
 o:=c.provider_object;
 IF (o->>'object'='payment_intent' AND o->>'id'=c.payment_object_id AND o->>'status'='succeeded'
     AND pg_catalog.jsonb_typeof(o->'amount_received')='number' AND (o->>'amount_received') ~ '^[1-9][0-9]{0,14}$'
     AND (o->>'currency') ~ '^[a-z]{3}$' AND o->'livemode'=pg_catalog.to_jsonb(p_mode)) IS NOT TRUE THEN
   RAISE EXCEPTION 'Collection proof required' USING ERRCODE='55000';
 END IF;
 IF EXISTS (SELECT 1 FROM public.stripe_connect_events e
   WHERE e.tenant_id=p_tenant AND e.provider_account_id=p_account AND e.livemode=p_mode
     AND e.event_type='payment_intent.succeeded' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN
   RAISE EXCEPTION 'Use the signed payment evidence' USING ERRCODE='55000';
 END IF;
 IF EXISTS (SELECT 1 FROM public.stripe_connect_events e
   WHERE e.tenant_id=p_tenant AND e.provider_account_id=p_account AND e.livemode=p_mode
     AND e.event_type='payment_intent.canceled' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN
   RAISE EXCEPTION 'Payment canceled at the provider' USING ERRCODE='55000', HINT='PARKED_PAYMENT_CANCELED';
 END IF;
 RETURN pg_catalog.jsonb_build_object('id',c.payment_object_id,'object','payment_intent','status','succeeded',
   'amount',o->'amount','amount_received',o->'amount_received','currency',o->>'currency','livemode',p_mode,
   'metadata','{}'::jsonb);
END $$;

-- Compare one listed refund or dispute with the local rows. A deferred event of
-- the reversal hides it only while it has ordinary attempts left; one left for
-- staff review or waiting for a stage never hides it. Every event that hides a
-- reversal is one money_due_work still lists. The reverse is not claimed: the
-- scheduler also lists a spent event to stop it, and a waiting event whose
-- stage arrived to recover it, and both are compared. A case opened in that
-- window stays for staff to dismiss, as before. Nothing here changes money.
CREATE OR REPLACE FUNCTION private.compare_bound_reversal(
 p_tenant uuid,p_account_id uuid,p_account text,p_binding uuid,p_kind text,p_item jsonb,p_listed timestamptz
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 v_id text; v_status text; v_amount bigint; v_currency text; v_pi text; v_created timestamptz;
 v_intake record; v_local record; v_mapped text; v_kind text; v_case jsonb;
BEGIN
 IF (pg_catalog.jsonb_typeof(p_item)='object' AND p_item->>'object'=p_kind
     AND (p_item->>'id') ~ CASE p_kind WHEN 'refund' THEN '^re_[A-Za-z0-9]+$' ELSE '^(dp|du)_[A-Za-z0-9]+$' END
     AND pg_catalog.jsonb_typeof(p_item->'status')='string'
     AND (pg_catalog.jsonb_typeof(p_item->'amount')='null'
       OR (pg_catalog.jsonb_typeof(p_item->'amount')='number' AND (p_item->>'amount') ~ '^(0|[1-9][0-9]{0,17})$'))
     AND (p_item->>'currency') ~ '^[a-z]{3}$'
     AND (pg_catalog.jsonb_typeof(p_item->'payment_intent')='null' OR (p_item->>'payment_intent') ~ '^pi_[A-Za-z0-9]+$')
     AND pg_catalog.jsonb_typeof(p_item->'created')='number' AND (p_item->>'created') ~ '^(0|[1-9][0-9]{0,10})$'
     AND (p_kind='refund' OR pg_catalog.jsonb_typeof(p_item->'livemode')='boolean')) IS NOT TRUE THEN
   RAISE EXCEPTION 'comparison_page_malformed' USING ERRCODE='22023',
     DETAIL='A listed refund or dispute names its kind, id, status, amount or null, currency, PaymentIntent or null and creation time; a dispute states its mode.';
 END IF;
 IF p_kind='dispute' AND p_item->'livemode'<>'false'::jsonb THEN
   RAISE EXCEPTION 'live_mode_refused' USING ERRCODE='22023', DETAIL='A live-mode dispute is never compared.';
 END IF;
 v_id:=p_item->>'id'; v_status:=p_item->>'status'; v_amount:=(p_item->>'amount')::bigint;
 v_currency:=p_item->>'currency'; v_pi:=p_item->>'payment_intent';
 v_created:=pg_catalog.to_timestamp((p_item->>'created')::double precision);
 IF v_pi IS NULL THEN RETURN NULL; END IF;
 SELECT d.id,d.legal_entity_id,d.stripe_refund_ids INTO v_intake FROM public.donations d
  WHERE d.tenant_id=p_tenant AND d.provider_account_ref=p_account AND d.livemode=false
    AND d.payment_account_binding_id=p_binding AND d.stripe_payment_intent_id=v_pi
  ORDER BY d.id LIMIT 1;
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF EXISTS (SELECT 1 FROM public.stripe_connect_events e
   WHERE e.tenant_id=p_tenant AND e.provider_account_id=p_account AND NOT e.livemode
     AND (e.processing_status IN ('received','processing')
       OR (e.processing_status='failed' AND e.process_attempts<e.max_attempts)
       OR (e.processing_status='deferred' AND e.process_attempts<e.max_attempts AND coalesce(e.processing_outcome->>'outcome','') NOT IN ('needs_review','awaiting_stage')))
     AND CASE WHEN p_kind='refund' AND e.event_type='charge.refunded' THEN e.raw_payload#>>'{data,object,payment_intent}'=v_pi
       WHEN p_kind='refund' THEN (e.event_type LIKE 'refund.%' OR e.event_type='charge.refund.updated')
         AND e.raw_payload#>>'{data,object,id}'=v_id
       ELSE e.event_type LIKE 'charge.dispute.%' AND e.raw_payload#>>'{data,object,id}'=v_id END) THEN
   RETURN NULL;
 END IF;
 IF p_kind='refund' THEN
   SELECT f.amount,f.currency,f.state INTO v_local FROM private.gift_refunds f
    WHERE f.tenant_id=p_tenant AND f.account=p_account AND f.livemode=false AND f.refund_id=v_id;
   IF NOT FOUND THEN
     IF v_status='succeeded' AND v_created<=p_listed-interval '1 hour'
        AND NOT coalesce(v_id=ANY(v_intake.stripe_refund_ids),false)
        AND NOT EXISTS (SELECT 1 FROM private.posted_refund_reservations r
          WHERE r.tenant_id=p_tenant AND r.donation_id=v_intake.id AND r.refund_id=v_id AND r.state IN ('held','confirmed'))
        AND NOT EXISTS (SELECT 1 FROM private.legacy_refund_effects l
          WHERE l.tenant_id=p_tenant AND l.account=p_account AND l.livemode=false AND l.refund_id=v_id)
        AND NOT EXISTS (SELECT 1 FROM public.contribution_refund_attempts a
          WHERE a.tenant_id=p_tenant AND a.donation_id=v_intake.id AND a.provider_reference_id=v_id
            AND (a.state='claimed' OR coalesce(a.provider_outcome->>'status','') NOT IN ('failed','canceled'))) THEN
       v_kind:='refund_missing_in_core';
     END IF;
   ELSIF v_local.state='confirmed' AND (v_status IN ('failed','canceled') OR v_currency<>v_local.currency
       OR (v_amount IS NOT NULL AND v_amount IS DISTINCT FROM v_local.amount)) THEN
     v_kind:='refund_mismatch';
   ELSIF v_local.state='failed' AND v_status='succeeded' AND v_created<=p_listed-interval '1 hour' THEN
     v_kind:='refund_mismatch';
   ELSIF v_local.state='pending' AND v_status IN ('succeeded','failed','canceled') AND v_created<=p_listed-interval '1 hour' THEN
     v_kind:='refund_mismatch';
   END IF;
 ELSE
   -- The same mapping the dispute reducer applies to a signed event.
   v_mapped:=CASE WHEN v_status IN ('warning_needs_response','warning_under_review') THEN 'warning'
     WHEN v_status IN ('warning_closed','prevented') THEN 'closed'
     WHEN v_status IN ('needs_response','under_review') THEN 'open' WHEN v_status IN ('lost','won') THEN v_status END;
   SELECT q.amount_cents,q.currency,q.status,q.observed_at INTO v_local FROM public.gift_disputes q
    WHERE q.tenant_id=p_tenant AND q.provider_account_ref=p_account AND q.livemode=false AND q.dispute_id=v_id;
   IF NOT FOUND THEN
     IF v_created<=p_listed-interval '1 hour' THEN v_kind:='dispute_missing_in_core'; END IF;
   ELSIF v_local.observed_at<=p_listed-interval '1 hour' AND ((v_mapped IS NOT NULL AND v_mapped<>v_local.status)
       OR v_currency<>v_local.currency OR (v_amount IS NOT NULL AND v_amount<>v_local.amount_cents)) THEN
     v_kind:='dispute_mismatch';
   END IF;
 END IF;
 IF v_kind IS NULL OR EXISTS (SELECT 1 FROM public.payment_event_cases c
   WHERE c.tenant_id=p_tenant AND c.event_id IS NULL AND c.kind=v_kind AND c.provenance='reconciliation'
     AND c.provider_account_ref=p_account AND c.livemode=false AND c.provider_object->>'id'=v_id
     AND c.resolution='dismissed' AND c.provider_object->'status'=p_item->'status'
     AND c.provider_object->'amount'=p_item->'amount' AND c.provider_object->'currency'=p_item->'currency') THEN
   RETURN NULL;
 END IF;
 v_case:=private.open_comparison_case(p_tenant,p_account_id,p_account,v_kind,v_pi,v_intake.id,v_intake.legal_entity_id,
   pg_catalog.jsonb_build_object('id',v_id,'object',p_kind,'status',v_status,'amount',p_item->'amount',
     'currency',v_currency,'payment_intent',v_pi,'created',p_item->'created')
   ||CASE WHEN p_kind='dispute' THEN pg_catalog.jsonb_build_object('livemode',false) ELSE '{}'::jsonb END,
   CASE v_kind WHEN 'refund_missing_in_core' THEN 'Refund at Stripe with no record in Core'
     WHEN 'refund_mismatch' THEN 'Refund differs between Stripe and Core'
     WHEN 'dispute_missing_in_core' THEN 'Dispute at Stripe with no record in Core'
     ELSE 'Dispute differs between Stripe and Core' END,
   pg_catalog.format('The scheduled comparison read %s %s on PaymentIntent %s, account %s (test mode), as %s, %s %s, and opened case %s for intake %s. Nothing was changed.',
     p_kind,v_id,v_pi,p_account,v_status,coalesce(v_amount::text,'no amount'),v_currency,v_kind,v_intake.id));
 RETURN CASE WHEN v_case IS NOT NULL THEN v_case||pg_catalog.jsonb_build_object('reversal_id',v_id) END;
END $$;

-- A replace keeps each function's owner and privileges; authenticated and
-- service_role hold no EXECUTE on either and gain none here.
REVOKE ALL ON FUNCTION private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz),
 private.parked_case_snapshot(uuid,uuid,text,boolean)
 FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz),
 private.parked_case_snapshot(uuid,uuid,text,boolean)
 TO tenant_guard;

COMMIT;
