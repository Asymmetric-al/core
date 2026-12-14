-- AL-2681 WP8c. Reconciliation recovery. A refund attempt that failed or was
-- canceled no longer hides a succeeded refund. A late processing or
-- payment_failed event after a snapshot adoption is stale. Each refund and
-- dispute keeps its own open case, and a dismissed comparison case holds while
-- the provider lists the same status, amount and currency. A snapshot adoption
-- and an event write of the same account wait for each other. A reversal page
-- names the cursor it continues from, and a complete payment pass marks the
-- reversal passes due.
-- EXPAND-EXCEPTION: The previous open-case index is dropped only after its replacement is built and both functions that named it name the replacement, all in this transaction; no caller names an index. The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. issue=AL-2681
-- payment_event_cases holds exception rows only. The index build takes SHARE on
-- it and the drop takes ACCESS EXCLUSIVE briefly; function DDL locks catalog
-- objects only. No ledger, event or payment row changes. The build fails with
-- 23505 and leaves nothing behind if two open cases of one kind name one refund
-- or dispute id; dismiss the extra case in parked work and apply again.
-- Apply before the worker; the previous worker's calls still succeed.
-- Read-only committed check:
-- SELECT to_regclass('public.payment_event_cases_one_open_comparison_per_object') IS NOT NULL;
-- Down: run rollback_20270198010000_al2681_reconciliation_recovery.sql. It
-- restores the previous bodies and index and keeps every case, resolution,
-- audit and pass row.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- One open comparison case per account, mode, kind and listed object: a refund
-- or dispute by its own id, a payment by its PaymentIntent.
CREATE UNIQUE INDEX payment_event_cases_one_open_comparison_per_object ON public.payment_event_cases
 (tenant_id,provider_account_ref,livemode,(CASE WHEN kind IN ('refund_missing_in_core','refund_mismatch','dispute_missing_in_core','dispute_mismatch') THEN coalesce(provider_object->>'id',payment_object_id) ELSE payment_object_id END),kind)
 WHERE provenance='reconciliation' AND resolved_at IS NULL;

-- Open a comparison case and its task unless one is open for the same object.
CREATE OR REPLACE FUNCTION private.open_comparison_case(
 p_tenant uuid,p_account_id uuid,p_account text,p_kind text,p_pi text,p_donation uuid,p_entity uuid,
 p_object jsonb,p_title text,p_description text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_case uuid; v_task uuid; v_now timestamptz:=pg_catalog.clock_timestamp();
BEGIN
 INSERT INTO public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id,
   provenance,provider_account_ref,livemode,provider_object)
 VALUES(p_tenant,p_kind,NULL,p_pi,p_donation,p_entity,'reconciliation',p_account,false,p_object)
 ON CONFLICT (tenant_id,provider_account_ref,livemode,(CASE WHEN kind IN ('refund_missing_in_core','refund_mismatch','dispute_missing_in_core','dispute_mismatch') THEN coalesce(provider_object->>'id',payment_object_id) ELSE payment_object_id END),kind)
   WHERE provenance='reconciliation' AND resolved_at IS NULL DO NOTHING
 RETURNING id INTO v_case;
 IF v_case IS NULL THEN RETURN NULL; END IF;
 INSERT INTO public.mission_control_tasks(tenant_id,title,description,status,urgency,source_module,issue_type,created_by_kind)
 VALUES(p_tenant,p_title,p_description,'open','high','payments','payment_comparison_case','system')
 RETURNING id INTO v_task;
 INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship,metadata)
 VALUES(p_tenant,v_task,'payment_event_case',v_case::text,'payment_event_case_opened',pg_catalog.jsonb_build_object(
   'kind',p_kind,'provenance','reconciliation','account_id',p_account_id,'provider_account_id',p_account,
   'payment_object_id',p_pi,'donation_id',p_donation,'compared_at',v_now));
 RETURN pg_catalog.jsonb_build_object('case_id',v_case,'task_id',v_task,'kind',p_kind,'payment_object_id',p_pi);
END $$;

-- Compare one listed payment with its intake. A dismissed case of the same kind
-- holds while the provider lists the payment with the same status, amounts and
-- currency.
CREATE OR REPLACE FUNCTION private.compare_bound_payment(
  p_tenant_id uuid,p_account_id uuid,p_account text,p_binding uuid,p_target_donation uuid,v_payment jsonb,p_listed_at timestamptz)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_pi TEXT;
  v_status TEXT;
  v_received BIGINT;
  v_currency TEXT;
  v_since TIMESTAMPTZ;
  v_intake RECORD;
  v_found BOOLEAN;
  v_core_paid BOOLEAN;
  v_kind TEXT;
  v_case UUID;
  v_task UUID;
  v_now timestamptz:=clock_timestamp();
  v_paid_seen timestamptz;
BEGIN
    IF (pg_catalog.jsonb_typeof(v_payment) = 'object'
        AND pg_catalog.jsonb_typeof(v_payment -> 'livemode') = 'boolean') IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'Every payment states its mode.';
    END IF;

    IF (v_payment -> 'livemode') <> 'false'::JSONB THEN
      RAISE EXCEPTION 'live_mode_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A live-mode payment is never compared.';
    END IF;

    IF ((v_payment ->> 'object') = 'payment_intent'
        AND (v_payment ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'status') = 'string'
        AND pg_catalog.jsonb_typeof(v_payment -> 'amount') = 'number'
        AND (v_payment ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'amount_received') = 'number'
        AND (v_payment ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'
        AND (v_payment ->> 'currency') ~ '^[a-z]{3}$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'created') = 'number'
        AND (v_payment ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$'
        AND (pg_catalog.jsonb_typeof(v_payment -> 'paid_at') IS NULL
             OR pg_catalog.jsonb_typeof(v_payment -> 'paid_at') = 'null'
             OR (pg_catalog.jsonb_typeof(v_payment -> 'paid_at') = 'number'
                 AND (v_payment ->> 'paid_at') ~ '^(0|[1-9][0-9]{0,10})$'))) IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'A payment is a PaymentIntent with a status, an integer amount and amount received, a currency, a creation time and, when it has one, the time it was paid.';
    END IF;

    v_pi := v_payment ->> 'id';
    v_status := v_payment ->> 'status';
    v_received := (v_payment ->> 'amount_received')::BIGINT;
    v_currency := v_payment ->> 'currency';
    v_since := COALESCE(
                 pg_catalog.to_timestamp((v_payment ->> 'paid_at')::DOUBLE PRECISION),
                 pg_catalog.to_timestamp((v_payment ->> 'created')::DOUBLE PRECISION)
               );

    SELECT d.id, d.legal_entity_id, d.status, d.amount, d.currency
      INTO v_intake
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.provider_account_ref = p_account
       AND d.livemode = false
       AND d.payment_account_binding_id = p_binding
       AND (d.stripe_payment_intent_id = v_pi OR (p_target_donation IS NOT NULL AND d.id=p_target_donation AND d.stripe_payment_intent_id IS NULL));
    v_found := FOUND;

    v_core_paid := v_found AND (
      v_intake.status = 'completed'
      OR EXISTS (
           SELECT 1
             FROM public.payment_observations AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.donation_id = v_intake.id
              AND p.effect_kind = 'succeeded'
         )
      OR EXISTS (
           SELECT 1
             FROM public.payment_event_cases AS c
            WHERE c.tenant_id = p_tenant_id
              AND c.donation_id = v_intake.id
              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
         )
    );

    v_kind := NULL;
    IF v_status = 'succeeded' THEN
      IF NOT v_found THEN
        v_kind := 'unmatched_payment';
      ELSIF v_received <> v_intake.amount OR v_currency <> v_intake.currency THEN
        v_kind := 'amount_mismatch';
      ELSIF NOT v_core_paid AND v_since <= v_now - INTERVAL '1 hour' THEN
        v_kind := 'effect_missing_in_core';
      END IF;
    ELSIF v_core_paid THEN
      SELECT LEAST(
               (SELECT pg_catalog.min(p.created_at)
                  FROM public.payment_observations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.donation_id = v_intake.id
                   AND p.effect_kind = 'succeeded'),
               (SELECT pg_catalog.min(c.created_at)
                  FROM public.payment_event_cases AS c
                 WHERE c.tenant_id = p_tenant_id
                   AND c.donation_id = v_intake.id
                   AND c.kind IN ('paid_after_abandon', 'paid_while_parked'))
             )
        INTO v_paid_seen;
      IF v_paid_seen IS NULL
         OR v_paid_seen < p_listed_at THEN
        v_kind := 'effect_missing_at_provider';
      END IF;
    END IF;

    IF v_kind IS NULL OR (v_kind='unmatched_payment' AND EXISTS(
      SELECT 1 FROM public.payment_event_cases c JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.id=c.event_id
      WHERE c.tenant_id=p_tenant_id AND c.provenance='event' AND c.resolved_at IS NULL
        AND c.payment_object_id=v_pi AND e.provider_account_id=p_account AND NOT e.livemode
    )) OR EXISTS (
      SELECT 1 FROM public.payment_event_cases AS c
       WHERE c.tenant_id = p_tenant_id AND c.event_id IS NULL AND c.kind = v_kind
         AND c.provenance = 'reconciliation' AND c.provider_account_ref = p_account AND c.livemode = false
         AND c.payment_object_id = v_pi AND c.resolution = 'dismissed'
         AND c.provider_object -> 'status' = v_payment -> 'status'
         AND c.provider_object -> 'amount' = v_payment -> 'amount'
         AND c.provider_object -> 'amount_received' = v_payment -> 'amount_received'
         AND c.provider_object -> 'currency' = v_payment -> 'currency'
    ) THEN RETURN NULL; END IF;

    v_case := NULL;
    INSERT INTO public.payment_event_cases (
      tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id,
      provenance, provider_account_ref, livemode, provider_object
    )
    VALUES (
      p_tenant_id, v_kind, NULL, v_pi,
      CASE WHEN v_found THEN v_intake.id END,
      CASE WHEN v_found THEN v_intake.legal_entity_id END,
      'reconciliation', p_account, false,
      pg_catalog.jsonb_build_object(
        'id', v_payment -> 'id',
        'object', v_payment -> 'object',
        'status', v_payment -> 'status',
        'amount', v_payment -> 'amount',
        'amount_received', v_payment -> 'amount_received',
        'currency', v_payment -> 'currency',
        'livemode', v_payment -> 'livemode',
        'created', v_payment -> 'created',
        'paid_at', v_payment -> 'paid_at'
      )
    )
    ON CONFLICT (tenant_id, provider_account_ref, livemode,
      (CASE WHEN kind IN ('refund_missing_in_core', 'refund_mismatch', 'dispute_missing_in_core', 'dispute_mismatch')
        THEN coalesce(provider_object ->> 'id', payment_object_id) ELSE payment_object_id END), kind)
      WHERE provenance = 'reconciliation' AND resolved_at IS NULL
      DO NOTHING
    RETURNING id INTO v_case;

    IF v_case IS NULL THEN RETURN NULL; END IF;

    INSERT INTO public.mission_control_tasks (
      tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind
    )
    VALUES (
      p_tenant_id,
      CASE v_kind
        WHEN 'unmatched_payment' THEN 'Payment at Stripe with no gift in Core'
        WHEN 'amount_mismatch' THEN 'Payment amount differs between Stripe and Core'
        WHEN 'effect_missing_in_core' THEN 'Payment succeeded at Stripe but not in Core'
        ELSE 'Gift paid in Core but not at Stripe'
      END,
      pg_catalog.format(
        'The scheduled comparison read PaymentIntent %s on account %s (test mode) as %s, %s %s, and found case %s for intake %s. Nothing was changed.',
        v_pi, p_account, v_status, v_received, v_currency,
        v_kind, COALESCE(v_intake.id::TEXT, 'none')
      ),
      'open',
      'high',
      'payments',
      'payment_comparison_case',
      'system'
    )
    RETURNING id INTO v_task;

    INSERT INTO public.mission_control_task_links (
      tenant_id, task_id, record_type, record_id, relationship, metadata
    )
    VALUES (
      p_tenant_id, v_task, 'payment_event_case', v_case::TEXT, 'payment_event_case_opened',
      pg_catalog.jsonb_build_object(
        'kind', v_kind,
        'provenance', 'reconciliation',
        'account_id', p_account_id,
        'provider_account_id', p_account,
        'payment_object_id', v_pi,
        'donation_id', CASE WHEN v_found THEN v_intake.id END,
        'compared_at', v_now
      )
    );

    RETURN jsonb_build_object('case_id',v_case,'task_id',v_task,'kind',v_kind,'payment_object_id',v_pi);
END $$;

DROP INDEX public.payment_event_cases_one_open_comparison;

-- Compare one listed refund or dispute with the local rows. A refund attempt
-- that failed or was canceled no longer accounts for a succeeded refund, and a
-- dismissed case of the same kind holds while the provider lists the reversal
-- with the same status, amount and currency. Nothing here changes money.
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

REVOKE ALL ON FUNCTION private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text),
 private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz),
 private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text),
 private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz),
 private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz)
 TO tenant_guard;

-- A complete payment pass marks the account's refund and dispute passes due.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$
 DELETE FROM private.provider_comparison_seen s WHERE s.account_id=p_account_id;
 DELETE FROM private.provider_comparison_passes p WHERE p.account_id=p_account_id AND p.kind='payment';$old$,
  $new$
 INSERT INTO private.provider_comparison_passes(tenant_id,account_id,kind,cursor,window_from)
 VALUES(p_tenant,p_account_id,'refund',NULL,NULL),(p_tenant,p_account_id,'dispute',NULL,NULL)
 ON CONFLICT (account_id,kind) DO NOTHING;
 DELETE FROM private.provider_comparison_seen s WHERE s.account_id=p_account_id;
 DELETE FROM private.provider_comparison_passes p WHERE p.account_id=p_account_id AND p.kind='payment';$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected private.compare_payment_absences text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- A snapshot adoption records no observation, so a later signed processing or
-- payment_failed event of the adopted payment is stale, never a move of the
-- paid gift.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$      IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned' THEN
$old$,
  $new$      IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned'
         OR (v_earlier IS NULL AND v_intake.status = 'completed' AND EXISTS (
           SELECT 1
             FROM public.parked_provider_resolutions AS r
            WHERE r.tenant_id = v_intake.tenant_id
              AND r.outcome = 'adopted'
              AND r.provider_account_ref = v_event.provider_account_id
              AND r.livemode = v_event.livemode
              AND r.payment_object_id = v_pi
              AND r.donation_id = v_intake.id
         )) THEN
$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
$new$];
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

-- A snapshot adoption takes the account row for update, so it waits for an
-- uncommitted event write of the account and an event write waits for it.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$ SELECT a.legal_entity_id INTO v_entity FROM public.payment_provider_accounts a WHERE a.tenant_id=p_tenant_id AND a.provider_account_id=v_account AND a.livemode=v_mode FOR NO KEY UPDATE;
$old$,
  $new$ IF v_proof IS NULL AND p_kind='event_case' AND p_action='adopt' THEN
   SELECT a.legal_entity_id INTO v_entity FROM public.payment_provider_accounts a WHERE a.tenant_id=p_tenant_id AND a.provider_account_id=v_account AND a.livemode=v_mode FOR UPDATE;
 ELSE
   SELECT a.legal_entity_id INTO v_entity FROM public.payment_provider_accounts a WHERE a.tenant_id=p_tenant_id AND a.provider_account_id=v_account AND a.livemode=v_mode FOR NO KEY UPDATE;
 END IF;
$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.resolve_parked_provider_work text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- A reversal page names the cursor it continues from, or null, and the probe
-- says whether a pass is due.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.compare_provider_reversals(uuid,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$      'created_gte',extract(epoch FROM v_pass_from)::bigint);
$old$,
  $new$      'created_gte',extract(epoch FROM v_pass_from)::bigint,'due',FOUND);
$new$,
  $old$      AND (pg_catalog.jsonb_typeof(p_page->'starting_after') IS NULL
        OR pg_catalog.jsonb_typeof(p_page->'starting_after')='null'
$old$,
  $new$      AND p_page?'starting_after'
      AND (pg_catalog.jsonb_typeof(p_page->'starting_after')='null'
$new$,
  $old$  IF pg_catalog.jsonb_typeof(p_page->'starting_after') IS NOT NULL
     AND (p_page->>'starting_after') IS DISTINCT FROM v_pass_cursor THEN
$old$,
  $new$  IF (p_page->>'starting_after') IS DISTINCT FROM v_pass_cursor THEN
$new$,
  $old$ LANGUAGE plpgsql
$old$,
  $new$ LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
$new$];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.compare_provider_reversals text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
