-- AL-2681 WP8c. Compare connected-account refunds and disputes, report paid gifts a
-- complete payment listing does not hold, list webhook-less cases in parked work,
-- open a case for each payment contradiction and record every reconciliation run.
-- LOCK-REVIEWED: issue=AL-2681 Function bodies name donations, donation_saga_outbox, stripe_connect_events, posted_gifts, gift_receipt_facts, staged_gifts and audit_logs without running. Replay takes AccessShareLock on them and rewrites none.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role retains USAGE and the same function privileges. issue=AL-2681
-- ACCESS EXCLUSIVE on payment_event_cases and parked_provider_resolutions for the
-- expanded checks, then a SHARE UPDATE EXCLUSIVE scan to validate each. SHARE on
-- payment_event_cases for the open-case index. The new private pass tables take
-- SHARE ROW EXCLUSIVE on tenants and payment_provider_accounts for their keys.
-- Function DDL locks catalog objects. No ledger, event or payment row changes.
-- Apply before the worker. The previous worker never calls the reversal comparison.
-- Read-only committed check:
-- SELECT to_regprocedure('tenant_guard.compare_provider_reversals(uuid,uuid,jsonb)') IS NOT NULL;
-- Down: run rollback_20270179010000_al2681_reconciliation_and_parked_work.sql after
-- rolling the worker back. It restores the previous function bodies and keeps the
-- opened cases, resolutions and recorded runs.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Refunds, disputes and contradictions become repair cases. Webhook cases keep
-- their signed event; reconciliation cases keep the listed provider object.
ALTER TABLE public.payment_event_cases
 DROP CONSTRAINT payment_event_cases_kind_check,
 DROP CONSTRAINT payment_event_cases_provenance_check,
 ADD CONSTRAINT payment_event_cases_kind_check CHECK (kind IN (
   'unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','effect_missing_in_core',
   'effect_missing_at_provider','operation_contradiction','payment_contradiction','refund_missing_in_core',
   'refund_mismatch','dispute_missing_in_core','dispute_mismatch'
 )) NOT VALID,
 ADD CONSTRAINT payment_event_cases_provenance_check CHECK (
   (provenance='event' AND event_id IS NOT NULL AND provider_account_ref IS NULL AND livemode IS NULL
    AND provider_object IS NULL
    AND kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','operation_contradiction','payment_contradiction'))
   OR (provenance='reconciliation' AND event_id IS NULL AND provider_account_ref IS NOT NULL AND livemode IS NOT NULL
    AND provider_object IS NOT NULL AND provider_account_ref ~ '^acct_[A-Za-z0-9]+$' AND livemode=false
    AND jsonb_typeof(provider_object)='object'
    AND kind IN ('unmatched_payment','amount_mismatch','effect_missing_in_core','effect_missing_at_provider',
      'refund_missing_in_core','refund_mismatch','dispute_missing_in_core','dispute_mismatch'))
 ) NOT VALID;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_kind_check;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_provenance_check;

-- A case adopted from its listed snapshot has no signed event to cite.
ALTER TABLE public.parked_provider_resolutions
 DROP CONSTRAINT parked_provider_resolutions_check,
 ADD CONSTRAINT parked_provider_resolutions_check CHECK (
   outcome<>'adopted' OR (donation_id IS NOT NULL AND payment_object_id IS NOT NULL
     AND (evidence_event_id IS NOT NULL OR item_kind='event_case'))
 ) NOT VALID;
ALTER TABLE public.parked_provider_resolutions VALIDATE CONSTRAINT parked_provider_resolutions_check;

-- The queue pages the new kinds beside the existing case page.
CREATE INDEX parked_work_comparison_case_page
 ON public.payment_event_cases(tenant_id,created_at DESC,id DESC)
 WHERE resolved_at IS NULL AND kind IN ('effect_missing_in_core','effect_missing_at_provider','payment_contradiction',
   'refund_missing_in_core','refund_mismatch','dispute_missing_in_core','dispute_mismatch');

-- The run writes only its own tenant's row.
GRANT INSERT ON public.giving_reconciliation_runs TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.giving_reconciliation_runs FOR INSERT TO tenant_guard
 WITH CHECK (tenant_id=(SELECT tenant_guard.current_tenant_id()));

-- One pass per account and listing. A refund or dispute pass keeps its cursor and
-- window here; a payment pass keeps when it began and what it has listed so far.
CREATE TABLE private.provider_comparison_passes (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('payment','refund','dispute')),
  cursor text CHECK (cursor ~ '^(re|dp|du)_[A-Za-z0-9]+$'),
  window_from timestamptz,
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (account_id,kind),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.payment_provider_accounts(tenant_id,id) ON DELETE CASCADE
);
CREATE TABLE private.provider_comparison_seen (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  payment_intent text NOT NULL CHECK (payment_intent ~ '^pi_[A-Za-z0-9]+$'),
  PRIMARY KEY (account_id,payment_intent),
  FOREIGN KEY (tenant_id,account_id) REFERENCES public.payment_provider_accounts(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE private.provider_comparison_passes ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.provider_comparison_passes FORCE ROW LEVEL SECURITY;
ALTER TABLE private.provider_comparison_seen ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.provider_comparison_seen FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard_isolation ON private.provider_comparison_passes TO tenant_guard
 USING (tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK (tenant_id=(SELECT tenant_guard.current_tenant_id()));
CREATE POLICY tenant_guard_isolation ON private.provider_comparison_seen TO tenant_guard
 USING (tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK (tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.provider_comparison_passes,private.provider_comparison_seen
 FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT SELECT,INSERT,UPDATE,DELETE ON private.provider_comparison_passes TO tenant_guard;
GRANT SELECT,INSERT,DELETE ON private.provider_comparison_seen TO tenant_guard;

-- One open case per account, payment, and kind, with the task that announces it.
CREATE OR REPLACE FUNCTION private.open_comparison_case(
 p_tenant uuid,p_account_id uuid,p_account text,p_kind text,p_pi text,p_donation uuid,p_entity uuid,
 p_object jsonb,p_title text,p_description text
) RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_case uuid; v_task uuid; v_now timestamptz:=pg_catalog.clock_timestamp();
BEGIN
 INSERT INTO public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id,
   provenance,provider_account_ref,livemode,provider_object)
 VALUES(p_tenant,p_kind,NULL,p_pi,p_donation,p_entity,'reconciliation',p_account,false,p_object)
 ON CONFLICT (tenant_id,provider_account_ref,livemode,payment_object_id,kind)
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

-- Compare one listed refund or dispute with the confirmed local rows. A reversal
-- whose signed event is still on its way, or that is under an hour old, waits for
-- a later pass. Nothing here changes money.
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
     AND (pg_catalog.jsonb_typeof(p_item->'created')='null'
       OR (pg_catalog.jsonb_typeof(p_item->'created')='number' AND (p_item->>'created') ~ '^(0|[1-9][0-9]{0,10})$'))
     AND (p_kind='refund' OR pg_catalog.jsonb_typeof(p_item->'livemode')='boolean')) IS NOT TRUE THEN
   RAISE EXCEPTION 'comparison_page_malformed' USING ERRCODE='22023',
     DETAIL='A listed refund or dispute names its kind, id, status, amount or null, currency, PaymentIntent or null and creation time or null; a dispute states its mode.';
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
     AND e.processing_status IN ('received','processing','failed','deferred')
     AND CASE p_kind WHEN 'refund' THEN e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%'
       ELSE e.event_type LIKE 'charge.dispute.%' END
     AND (e.raw_payload#>>'{data,object,id}'=v_id OR e.raw_payload#>>'{data,object,payment_intent}'=v_pi)) THEN
   RETURN NULL;
 END IF;
 IF p_kind='refund' THEN
   SELECT f.amount,f.currency,f.state INTO v_local FROM private.gift_refunds f
    WHERE f.tenant_id=p_tenant AND f.account=p_account AND f.livemode=false AND f.refund_id=v_id;
   IF NOT FOUND THEN
     IF v_status='succeeded' AND v_created<=p_listed-interval '1 hour'
        AND NOT coalesce(v_id=ANY(v_intake.stripe_refund_ids),false)
        AND NOT EXISTS (SELECT 1 FROM private.posted_refund_reservations r
          WHERE r.tenant_id=p_tenant AND r.donation_id=v_intake.id AND r.refund_id=v_id)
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
-- within an hour of either end of the window waits for the next pass.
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

-- The provider object a reconciliation case listed, as adoption evidence. A
-- stored signed event for the same PaymentIntent must be used instead.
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
 RETURN pg_catalog.jsonb_build_object('id',c.payment_object_id,'object','payment_intent','status','succeeded',
   'amount',o->'amount','amount_received',o->'amount_received','currency',o->>'currency','livemode',p_mode,
   'metadata','{}'::jsonb);
END $$;

-- Bounded checks beside the linkage findings. Each reports at most 1000 and
-- names the first 20. Receipt parity covers the posted gifts of this page.
CREATE OR REPLACE FUNCTION private.reconciliation_invariants(p_tenant uuid,p_donations uuid[])
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT pg_catalog.jsonb_build_object(
  'openCases',(SELECT pg_catalog.jsonb_build_object('count',count(*),'items',coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('caseId',x.id,'kind',x.kind) ORDER BY x.n) FILTER (WHERE x.n<=20),'[]'::jsonb))
    FROM (SELECT c.id,c.kind,row_number() OVER (ORDER BY c.created_at,c.id) AS n FROM public.payment_event_cases c
     WHERE c.tenant_id=p_tenant AND c.resolved_at IS NULL ORDER BY c.created_at,c.id LIMIT 1000) x),
  'agedReservations',(SELECT pg_catalog.jsonb_build_object('count',count(*),'items',coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('operationId',x.operation_id,'postedGiftId',x.posted_gift_id) ORDER BY x.n)
      FILTER (WHERE x.n<=20),'[]'::jsonb))
    FROM (SELECT r.operation_id,r.posted_gift_id,row_number() OVER (ORDER BY o.created_at,r.operation_id) AS n
      FROM private.posted_refund_reservations r
      JOIN public.donation_saga_outbox o ON o.tenant_id=r.tenant_id AND o.id=r.operation_id
     WHERE r.tenant_id=p_tenant AND r.state='held' AND o.status IN ('parked','dead_letter')
       AND o.created_at<statement_timestamp()-interval '1 day'
     ORDER BY o.created_at,r.operation_id LIMIT 1000) x),
  'exhaustedEvents',(SELECT pg_catalog.jsonb_build_object('count',count(*),'items',coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('eventId',x.id,'eventType',x.event_type) ORDER BY x.n) FILTER (WHERE x.n<=20),'[]'::jsonb))
    FROM (SELECT e.id,e.event_type,row_number() OVER (ORDER BY e.received_at,e.id) AS n FROM public.stripe_connect_events e
     WHERE e.tenant_id=p_tenant AND e.processing_status='deferred' AND e.process_attempts>=e.max_attempts
       AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%')
     ORDER BY e.received_at,e.id LIMIT 1000) x),
  'receiptParity',(SELECT pg_catalog.jsonb_build_object('count',count(*),'items',coalesce(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('postedGiftId',x.id) ORDER BY x.n) FILTER (WHERE x.n<=20),'[]'::jsonb))
    FROM (SELECT g.id,row_number() OVER (ORDER BY g.id) AS n FROM public.posted_gifts g
      CROSS JOIN LATERAL (SELECT f.total_amount_cents FROM public.gift_receipt_facts f
        WHERE f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id ORDER BY f.facts_version DESC LIMIT 1) fact
      CROSS JOIN LATERAL (SELECT coalesce(sum(b.cents),0)::bigint AS cents
        FROM private.posted_refundable_balances(g.tenant_id,g.id) b) current_lines
     WHERE g.tenant_id=p_tenant AND g.donation_id=ANY(p_donations) AND fact.total_amount_cents<>current_lines.cents
     ORDER BY g.id LIMIT 1000) x))
$$;

REVOKE ALL ON FUNCTION private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text),
 private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz),
 private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb),
 private.parked_case_snapshot(uuid,uuid,text,boolean),
 private.reconciliation_invariants(uuid,uuid[])
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.open_comparison_case(uuid,uuid,text,text,text,uuid,uuid,jsonb,text,text),
 private.compare_bound_reversal(uuid,uuid,text,uuid,text,jsonb,timestamptz),
 private.compare_payment_absences(uuid,uuid,text,uuid,boolean,timestamptz,boolean,jsonb),
 private.parked_case_snapshot(uuid,uuid,text,boolean),
 private.reconciliation_invariants(uuid,uuid[])
 TO tenant_guard;

-- Webhook-less cases join the queue, and a linked refund the provider still
-- reports as pending stays listed until its reservation settles.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$   WHERE rr.tenant_id=p_tenant AND rr.read_started_at>statement_timestamp()-interval '1 day'$old$,
  $new$   WHERE rr.tenant_id=p_tenant AND (rr.read_started_at>statement_timestamp()-interval '1 day' OR rr.state='held')$new$,
  $old$
  UNION ALL
  (SELECT 'event',e.id,e.received_at$old$,
  $new$
  UNION ALL
  (SELECT 'event_case',c.id,c.created_at FROM public.payment_event_cases c
   WHERE c.tenant_id=p_tenant AND c.resolved_at IS NULL
    AND c.kind IN ('effect_missing_in_core','effect_missing_at_provider','payment_contradiction','refund_missing_in_core','refund_mismatch','dispute_missing_in_core','dispute_mismatch')
    AND (c.created_at,c.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY c.created_at DESC,c.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at$new$,
  $old$'requestKind',o.request_kind,$old$,
  $new$'requestKind',o.request_kind,'provenance',c.provenance,$new$,
  E' STABLE\n SET search_path',
  E' STABLE PARALLEL UNSAFE SECURITY INVOKER\n SET search_path'];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected private.parked_work_page text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- A snapshot adoption has no signed event to name on the staged gift.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('private.parked_held_collection(uuid,uuid,uuid,uuid,jsonb,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$ SELECT e.stripe_event_id INTO STRICT event_name FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.id=p_event;$old$,
  $new$ IF p_event IS NOT NULL THEN
   SELECT e.stripe_event_id INTO STRICT event_name FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.id=p_event;
 END IF;$new$,
  E' LANGUAGE plpgsql\n',
  E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER\n'];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected private.parked_held_collection text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- A contradiction on a matched intake opens a structured case beside its task.
-- The paid gift and every money row stay as they are.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.money_apply_payment_event(uuid)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;
$old$,
  $new$
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;

  v_case_id := NULL;
  IF v_intake.id IS NOT NULL AND (v_reason IN ('cancel_after_success', 'success_after_cancel')
      OR (v_reason = 'amount_mismatch' AND v_intake.stripe_payment_intent_id = v_pi)) THEN
    INSERT INTO public.payment_event_cases (tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id)
    VALUES (v_event.tenant_id, 'payment_contradiction', p_event_id, v_pi, v_intake.id, v_intake.legal_entity_id)
    ON CONFLICT (tenant_id, event_id, kind) DO NOTHING
    RETURNING id INTO v_case_id;
  END IF;
$new$,
  $old$
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    )
  );
$old$,
  $new$
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    ) || CASE WHEN v_case_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object('case_id', v_case_id) END
  );
$new$,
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

-- Compare one page of an account's refunds or disputes over its own window. A
-- probe answers the pass in progress, so the next tick resumes it.
CREATE OR REPLACE FUNCTION tenant_guard.compare_provider_reversals(p_tenant_id uuid,p_account_id uuid,p_page jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $function$
DECLARE
  v_account record; v_binding uuid; v_kind text; v_pattern text; v_pass_cursor text; v_pass_from timestamptz;
  v_item jsonb; v_case jsonb; v_opened jsonb; v_compared integer; v_complete boolean;
  v_cursor text; v_page_from timestamptz; v_window_from timestamptz; v_listed timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_opened:='[]'::jsonb;
  v_compared:=0;
  IF pg_catalog.current_setting('transaction_isolation')<>'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001',
      DETAIL='Comparing reversals runs only at READ COMMITTED.';
  END IF;
  SELECT a.id,a.provider_account_id,a.livemode INTO v_account FROM public.payment_provider_accounts a
   WHERE a.id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant' USING ERRCODE='42501';
  END IF;
  IF v_account.livemode IS NOT FALSE THEN
    RAISE EXCEPTION 'live_mode_refused' USING ERRCODE='22023', DETAIL='Only a test-mode account is compared.';
  END IF;
  v_kind:=CASE WHEN pg_catalog.jsonb_typeof(p_page)='object' THEN p_page->>'kind' END;
  IF v_kind IS NULL OR v_kind NOT IN ('refund','dispute') THEN
    RAISE EXCEPTION 'comparison_page_malformed' USING ERRCODE='22023', DETAIL='A page names refund or dispute.';
  END IF;
  SELECT b.id INTO v_binding FROM public.payment_account_bindings b
   WHERE b.tenant_id=p_tenant_id AND b.provider_account_ref=v_account.provider_account_id AND b.livemode=v_account.livemode
     AND b.status IN ('pending','active','restricted') FOR SHARE;
  IF NOT FOUND OR (p_page?'binding_id' AND p_page->>'binding_id' IS DISTINCT FROM v_binding::text)
     OR EXISTS (SELECT 1 FROM public.payment_account_bindings other WHERE other.tenant_id=p_tenant_id
       AND other.provider_account_ref=v_account.provider_account_id AND other.livemode=v_account.livemode AND other.id<>v_binding) THEN
    RETURN pg_catalog.jsonb_build_object('outcome','no_binding');
  END IF;
  SELECT p.cursor,p.window_from INTO v_pass_cursor,v_pass_from FROM private.provider_comparison_passes p
   WHERE p.account_id=p_account_id AND p.kind=v_kind;
  IF p_page->'position'='true'::jsonb THEN
    RETURN pg_catalog.jsonb_build_object('outcome','position','kind',v_kind,'cursor',v_pass_cursor,
      'created_gte',extract(epoch FROM v_pass_from)::bigint);
  END IF;
  v_pattern:=CASE v_kind WHEN 'refund' THEN '^re_[A-Za-z0-9]+$' ELSE '^(dp|du)_[A-Za-z0-9]+$' END;
  IF (pg_catalog.jsonb_typeof(p_page->'items')='array'
      AND pg_catalog.jsonb_array_length(p_page->'items')<=100
      AND pg_catalog.jsonb_typeof(p_page->'complete')='boolean'
      AND (pg_catalog.jsonb_typeof(p_page->'next_cursor')='null'
        OR (pg_catalog.jsonb_typeof(p_page->'next_cursor')='string' AND (p_page->>'next_cursor') ~ v_pattern))
      AND ((p_page->'complete')='true'::jsonb OR pg_catalog.jsonb_typeof(p_page->'next_cursor')='string')
      AND pg_catalog.jsonb_typeof(p_page->'listed_at')='number'
      AND pg_catalog.jsonb_typeof(p_page->'created_gte')='number'
      AND (p_page->>'created_gte') ~ '^(0|[1-9][0-9]{0,10})$'
      AND (pg_catalog.jsonb_typeof(p_page->'starting_after') IS NULL
        OR pg_catalog.jsonb_typeof(p_page->'starting_after')='null'
        OR (pg_catalog.jsonb_typeof(p_page->'starting_after')='string' AND (p_page->>'starting_after') ~ v_pattern))) IS NOT TRUE THEN
    RAISE EXCEPTION 'comparison_page_malformed' USING ERRCODE='22023',
      DETAIL='A page holds at most 100 items of its kind, a complete flag, a cursor of its kind or null, the time it was listed and the whole second it was listed from; a page that is not complete names its cursor.';
  END IF;
  IF pg_catalog.jsonb_typeof(p_page->'starting_after') IS NOT NULL
     AND (p_page->>'starting_after') IS DISTINCT FROM v_pass_cursor THEN
    RAISE EXCEPTION 'comparison_cursor_changed' USING ERRCODE='22023',
      DETAIL='A page continues a pass only from the cursor this database holds for it.';
  END IF;
  v_page_from:=pg_catalog.to_timestamp((p_page->>'created_gte')::double precision);
  IF v_pass_cursor IS NOT NULL AND v_pass_from IS NOT NULL AND v_page_from<>v_pass_from THEN
    RAISE EXCEPTION 'comparison_window_changed' USING ERRCODE='22023',
      DETAIL='A page of a pass in progress is listed from the bound the pass began with.';
  END IF;
  v_window_from:=CASE WHEN v_pass_cursor IS NULL THEN v_page_from ELSE coalesce(v_pass_from,v_page_from) END;
  v_listed:=least(pg_catalog.to_timestamp((p_page->>'listed_at')::double precision),pg_catalog.clock_timestamp());
  FOR v_item IN SELECT value FROM pg_catalog.jsonb_array_elements(p_page->'items') LOOP
    v_case:=private.compare_bound_reversal(p_tenant_id,p_account_id,v_account.provider_account_id,v_binding,v_kind,v_item,v_listed);
    IF v_case IS NOT NULL THEN v_opened:=v_opened||pg_catalog.jsonb_build_array(v_case); END IF;
    v_compared:=v_compared+1;
  END LOOP;
  v_complete:=(p_page->>'complete')::boolean;
  v_cursor:=CASE WHEN v_complete THEN NULL ELSE p_page->>'next_cursor' END;
  IF v_complete THEN
    DELETE FROM private.provider_comparison_passes p WHERE p.account_id=p_account_id AND p.kind=v_kind;
  ELSE
    INSERT INTO private.provider_comparison_passes(tenant_id,account_id,kind,cursor,window_from)
    VALUES(p_tenant_id,p_account_id,v_kind,v_cursor,v_window_from)
    ON CONFLICT (account_id,kind) DO UPDATE SET cursor=excluded.cursor,window_from=excluded.window_from;
  END IF;
  RETURN pg_catalog.jsonb_build_object('outcome','compared','kind',v_kind,'compared',v_compared,'opened',v_opened,
    'complete',v_complete,'cursor',v_cursor,'tenant_id',tenant_guard.current_tenant_id());
END $function$;
REVOKE ALL ON FUNCTION tenant_guard.compare_provider_reversals(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.compare_provider_reversals(uuid,uuid,jsonb) TO service_role;

-- A complete payment listing also reports paid gifts it did not hold.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.compare_provider_payments(uuid,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$
  UPDATE public.payment_provider_accounts
     SET payments_cursor = v_cursor,$old$,
  $new$
  v_opened := v_opened || private.compare_payment_absences(p_tenant_id, p_account_id, v_account.provider_account_id,
    v_binding, v_account.payments_cursor IS NULL, v_window_from, v_complete, p_page);

  UPDATE public.payment_provider_accounts
     SET payments_cursor = v_cursor,$new$,
  E' LANGUAGE plpgsql\n',
  E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE\n'];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.compare_provider_payments text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

-- Webhook-less and contradiction cases resolve through parked work. A
-- reconciliation case adopts from its listed snapshot under finance review, or
-- any of them is dismissed with an audited reason. Signed cases keep their proof.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$ WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','operation_contradiction');$old$,
  $new$ WHERE c.tenant_id=p_tenant_id AND c.id=p_id;$new$,
  $old$
 ELSIF p_action<>'adopt' THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;$old$,
  $new$
 ELSIF p_action='abandon' AND p_lines IS NULL AND (ec.provenance='reconciliation' OR ec.kind='payment_contradiction') THEN
   INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
    source_donation_id,donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
   VALUES(p_tenant_id,p_kind,p_id,p_generation,'abandoned',reason,ctx.actor_id,ctx.assignment_id,v_source,v_source,v_proof,v_account,v_mode,ec.payment_object_id);
   UPDATE public.payment_event_cases c SET resolution='dismissed',resolution_reason=reason,resolved_by=ctx.actor_id,
    resolved_assignment_id=ctx.assignment_id,resolved_at=clock_timestamp(),
    resolution_details=jsonb_build_object('evidence_event_id',v_proof,'donation_id',v_source)
    WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NULL;
   INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
   VALUES(p_tenant_id,ctx.actor_id,'parked_provider_work_resolved',p_kind,p_id::text,jsonb_build_object('outcome','abandoned','generation',p_generation,'assignment_id',ctx.assignment_id));
   RETURN jsonb_build_object('outcome','abandoned','donationId',v_source,'replayed',false);
 ELSIF p_action<>'adopt' OR ec.kind NOT IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','operation_contradiction','effect_missing_in_core') THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;$new$,
  $old$
 IF v_proof IS NOT NULL THEN
   obj:=private.parked_payment_proof(p_tenant_id,v_proof,v_account,v_mode);pi:=obj->>'id';$old$,
  $new$
 IF v_proof IS NULL AND p_kind='event_case' THEN
   IF v_live_binding NOT IN ('pending','active','restricted') THEN
     RAISE EXCEPTION 'Binding unavailable' USING ERRCODE='55000';
   END IF;
   obj:=private.parked_case_snapshot(p_tenant_id,p_id,v_account,v_mode);pi:=obj->>'id';
   IF intake.stripe_payment_intent_id IS NOT NULL AND intake.stripe_payment_intent_id<>pi THEN
     RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='55000';
   END IF;
 END IF;
 IF v_proof IS NOT NULL THEN
   obj:=private.parked_payment_proof(p_tenant_id,v_proof,v_account,v_mode);pi:=obj->>'id';$new$,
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

-- Every run is recorded with its invariants; any finding fails the run.
DO $patch$
DECLARE
 definition text:=pg_catalog.pg_get_functiondef('tenant_guard.run_local_giving_reconciliation(uuid,uuid)'::regprocedure);
 edits constant text[]:=ARRAY[
  $old$
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
$old$,
  $new$
  v_result jsonb;
  v_invariants jsonb;
  v_run uuid;
  v_started timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  v_run := pg_catalog.gen_random_uuid();
  v_started := pg_catalog.clock_timestamp();
$new$,
  $old$
  ) AS paid;
  RETURN v_result;
END;$old$,
  $new$
  ) AS paid;
  v_invariants := private.reconciliation_invariants(v_ctx.tenant_id, v_keys[1:50]);
  v_result := v_result || pg_catalog.jsonb_build_object(
    'runId', v_run,
    'invariants', v_invariants,
    'status', CASE WHEN v_result->>'status' = 'failed' OR EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_each(v_invariants) AS i WHERE (i.value->>'count')::integer > 0
      ) THEN 'failed' ELSE 'succeeded' END);
  INSERT INTO public.giving_reconciliation_runs (
    id, tenant_id, run_type, status, checked_counts, findings, started_at, finished_at
  ) VALUES (
    v_run, v_ctx.tenant_id, 'full', v_result->>'status', v_result->'checkedCounts',
    pg_catalog.jsonb_build_object('after', p_after, 'nextCursor', v_result->'nextCursor',
      'items', v_result->'findings', 'invariants', v_invariants,
      'requestedBy', v_ctx.actor_id, 'assignmentId', v_ctx.assignment_id),
    v_started, pg_catalog.clock_timestamp()
  );
  RETURN v_result;
END;$new$,
  E' LANGUAGE plpgsql\n',
  E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE\n'];
BEGIN
 FOR i IN 1..pg_catalog.array_length(edits,1)/2 LOOP
   IF (length(definition)-length(replace(definition,edits[2*i-1],'')))<>length(edits[2*i-1]) THEN
     RAISE EXCEPTION 'Unexpected tenant_guard.run_local_giving_reconciliation text %',i;
   END IF;
   definition:=replace(definition,edits[2*i-1],edits[2*i]);
 END LOOP;
 EXECUTE definition;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- The money schedule's entry, as for payments: an unknown account answers
-- unknown_anchor instead of raising.
CREATE OR REPLACE FUNCTION public.compare_provider_reversals(p_account_id uuid,p_page jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $function$
DECLARE v_tenant uuid;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.payment_provider_accounts AS a WHERE a.id=p_account_id;
  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor','account_id',p_account_id);
  END IF;
  RETURN tenant_guard.compare_provider_reversals(v_tenant,p_account_id,p_page);
END $function$;
REVOKE ALL ON FUNCTION public.compare_provider_reversals(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.compare_provider_reversals(uuid,jsonb) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
