-- AL-2681 WP8c. The provider comparison refuses a listed refund or dispute with
-- no creation time, is no longer hidden by a reversal event the worker will not
-- process again or that names another reversal, compares a local refund still
-- pending, ignores a released reservation, and leaves out a gift adopted from
-- provider evidence. Dismissal evidence must name the case's payment, and a
-- signed cancel after a snapshot adoption opens a contradiction case.
-- LOCK-REVIEWED: issue=AL-2681 Function bodies name donations, stripe_connect_events, payment_observations and parked_provider_resolutions without running. Replay takes AccessShareLock on them and rewrites none.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role retains USAGE and the same function privileges. issue=AL-2681
-- Function DDL locks catalog objects only. No table, index, ledger, event or
-- payment row changes. Apply before the worker. The previous worker's calls
-- still succeed for every listed refund or dispute that carries a creation
-- time, which the provider always sends. That worker passes a missing time as
-- null, which this SQL now refuses, so while the database is ahead of the
-- workers such a page fails that run instead of being compared.
-- Read-only committed check:
-- SELECT pg_catalog.pg_get_functiondef('private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz)'::regprocedure) LIKE '%process_attempts<e.max_attempts%';
-- Down: run rollback_20270190010000_al2681_reconciliation_follow_up.sql. It
-- restores the previous bodies and keeps every case, resolution and audit row.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Compare one listed refund or dispute with the local rows. A reversal under an
-- hour old, or whose own signed event the worker will still process, waits for
-- a later pass. A refund event of the charge waits for every refund on its
-- payment. Nothing here changes money.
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
       OR (e.processing_status IN ('failed','deferred') AND e.process_attempts<e.max_attempts))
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
          WHERE a.tenant_id=p_tenant AND a.donation_id=v_intake.id AND a.provider_reference_id=v_id) THEN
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
 IF v_kind IS NULL THEN RETURN NULL; END IF;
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

-- Record what a payment pass has listed. When a complete pass ends, open a case
-- for each paid gift on the binding it should have listed but did not. A gift
-- within an hour of either end of the window waits for the next pass, and a gift
-- adopted from provider evidence names a payment the window need not hold.
CREATE OR REPLACE FUNCTION private.compare_payment_absences(
 p_tenant uuid,p_account_id uuid,p_account text,p_binding uuid,p_first boolean,p_window_from timestamptz,
 p_complete boolean,p_page jsonb
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_from timestamptz; v_started timestamptz; v_gift record; v_case jsonb; v_opened jsonb:='[]'::jsonb;
BEGIN
 IF p_first THEN
   DELETE FROM private.provider_comparison_seen s WHERE s.account_id=p_account_id;
   INSERT INTO private.provider_comparison_passes(tenant_id,account_id,kind,cursor,window_from,started_at)
   VALUES(p_tenant,p_account_id,'payment',NULL,p_window_from,pg_catalog.clock_timestamp())
   ON CONFLICT (account_id,kind) DO UPDATE SET window_from=excluded.window_from,started_at=excluded.started_at;
 END IF;
 SELECT p.window_from,p.started_at INTO v_from,v_started FROM private.provider_comparison_passes p
  WHERE p.account_id=p_account_id AND p.kind='payment';
 IF NOT FOUND THEN RETURN v_opened; END IF;
 INSERT INTO private.provider_comparison_seen(tenant_id,account_id,payment_intent)
 SELECT p_tenant,p_account_id,item->>'id' FROM pg_catalog.jsonb_array_elements(p_page->'payments') item
 ON CONFLICT DO NOTHING;
 IF NOT p_complete THEN RETURN v_opened; END IF;
 IF v_from IS NOT NULL THEN
   FOR v_gift IN
     SELECT d.id,d.legal_entity_id,d.stripe_payment_intent_id AS pi FROM public.donations d
      WHERE d.tenant_id=p_tenant AND d.provider_account_ref=p_account AND d.livemode=false
        AND d.payment_account_binding_id=p_binding AND d.stripe_payment_intent_id IS NOT NULL
        AND d.created_at>=v_from+interval '1 hour' AND d.created_at<=v_started-interval '1 hour'
        AND (d.status='completed' OR EXISTS (SELECT 1 FROM public.payment_observations o
          WHERE o.tenant_id=d.tenant_id AND o.donation_id=d.id AND o.effect_kind='succeeded'))
        AND NOT EXISTS (SELECT 1 FROM private.provider_comparison_seen s
          WHERE s.account_id=p_account_id AND s.payment_intent=d.stripe_payment_intent_id)
        AND NOT EXISTS (SELECT 1 FROM public.payment_event_cases c
          WHERE c.tenant_id=d.tenant_id AND c.provenance='reconciliation' AND c.resolved_at IS NULL
            AND c.provider_account_ref=p_account AND c.livemode=false AND c.payment_object_id=d.stripe_payment_intent_id
            AND c.kind='effect_missing_at_provider')
        AND NOT EXISTS (SELECT 1 FROM public.parked_provider_resolutions r
          WHERE r.tenant_id=d.tenant_id AND r.outcome='adopted' AND r.provider_account_ref=p_account AND r.livemode=false
            AND r.payment_object_id=d.stripe_payment_intent_id AND r.donation_id=d.id)
      ORDER BY d.created_at,d.id LIMIT 100
   LOOP
     v_case:=private.open_comparison_case(p_tenant,p_account_id,p_account,'effect_missing_at_provider',v_gift.pi,
       v_gift.id,v_gift.legal_entity_id,pg_catalog.jsonb_build_object('id',v_gift.pi,'object','payment_intent',
         'absent',true,'livemode',false,'created_gte',extract(epoch FROM v_from)::bigint,'listed_at',p_page->'listed_at'),
       'Gift paid in Core but not at Stripe',
       pg_catalog.format('A complete listing of account %s (test mode) from %s did not hold PaymentIntent %s, which intake %s paid. Nothing was changed.',
         p_account,v_from,v_gift.pi,v_gift.id));
     IF v_case IS NOT NULL THEN v_opened:=v_opened||pg_catalog.jsonb_build_array(v_case); END IF;
   END LOOP;
 END IF;
 DELETE FROM private.provider_comparison_seen s WHERE s.account_id=p_account_id;
 DELETE FROM private.provider_comparison_passes p WHERE p.account_id=p_account_id AND p.kind='payment';
 RETURN v_opened;
END $$;

REVOKE ALL ON FUNCTION private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz),
 private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz),
 private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb)
 TO tenant_guard;

-- A snapshot adoption records no observation, so a later signed cancel of the
-- adopted payment is a contradiction too, never a move of the paid gift.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$
    IF v_earlier = 'succeeded' AND v_effect = 'canceled' THEN
      v_reason := 'cancel_after_success';$old$,
  $new$
    IF v_effect = 'canceled' AND (v_earlier = 'succeeded' OR (v_earlier IS NULL AND v_intake.status = 'completed'
        AND EXISTS (
          SELECT 1
            FROM public.parked_provider_resolutions AS r
           WHERE r.tenant_id = v_intake.tenant_id
             AND r.outcome = 'adopted'
             AND r.provider_account_ref = v_event.provider_account_id
             AND r.livemode = v_event.livemode
             AND r.payment_object_id = v_pi
             AND r.donation_id = v_intake.id
        ))) THEN
      v_reason := 'cancel_after_success';$new$,
  E' LANGUAGE plpgsql\n',
  E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER\n'];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.money_apply_payment_event text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- A webhook-less case keeps only evidence that names its own payment.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$
   IF p_event IS NOT NULL AND ec.event_id IS NOT NULL AND p_event<>ec.event_id THEN RAISE EXCEPTION 'Evidence unavailable' USING ERRCODE='P0002'; END IF;$old$,
  $new$
   IF p_event IS NOT NULL AND ec.event_id IS NOT NULL AND p_event<>ec.event_id THEN RAISE EXCEPTION 'Evidence unavailable' USING ERRCODE='P0002'; END IF;
   IF p_event IS NOT NULL AND ec.provenance='reconciliation' AND NOT EXISTS (SELECT 1 FROM public.stripe_connect_events e
       WHERE e.tenant_id=p_tenant_id AND e.id=p_event AND e.raw_payload#>>'{data,object,id}'=ec.payment_object_id) THEN
     RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='22023';
   END IF;$new$,
  E' LANGUAGE plpgsql\n',
  E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE\n'];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.resolve_parked_provider_work text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
