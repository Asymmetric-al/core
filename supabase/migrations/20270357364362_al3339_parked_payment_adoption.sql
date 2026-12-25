-- AL-3339 ISM-02. A PaymentIntent that names an invoice is recorded from that
-- invoice, never adopted as a one-time gift. Its payment event can arrive
-- first: the account comparison then opened an unmatched-payment case at once,
-- staff could adopt it, and the invoice later failed on the unique payment
-- reference (donations_line_payment_reference_key).
--
-- private.payment_awaits_invoice answers for the comparison, the parked queue,
-- the adoption command and the payment reducer. The reference comes from the
-- signed payment event or, when no event arrived, from the provider's listing,
-- which private.listed_payment_invoices keeps. An unknown invoice counts as
-- awaited: Core has often not seen it yet. Only the reducer's own answer that
-- the paid invoice is not a Core monthly gift releases the payment.
--
-- Stripe does not promise that reference on every invoice payment. So a signed
-- payment that names no invoice, matches no intake and was made by a customer
-- Core bills monthly is not adopted either (private.payment_of_monthly_customer).
-- The payment reducer does not use that rule: it still opens a case for such a
-- payment. Staff can dismiss an event's unmatched payment for both reasons;
-- otherwise the case could be neither adopted nor closed.
--
-- A collected payment whose event never arrived can now be adopted on screen
-- from the provider's listing, which the adoption command already accepted. The
-- queue shows that evidence and the destination lookup accepts it only where the
-- command would take it. A listing carries no metadata and does not always prove
-- what a payment is, so private.parked_snapshot_refusal refuses, in the command
-- too, while a payment operation may still own the payment, and for a payment
-- with no intake until the provider's listing states that it has no invoice.
--
-- No existing row changes. The new table is empty and holds only listed
-- payments Core has no gift for. Its keys take a brief SHARE ROW EXCLUSIVE lock
-- on public.tenants and public.payment_provider_accounts; function DDL locks
-- catalog objects only.
-- Apply before the worker and the admin app. The previous worker states nothing
-- about an invoice, so signed events still protect those payments and a listed
-- payment with no intake stays unadoptable until the new worker lists it. The
-- previous app sends no lookup without an event and ignores the new fields.
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE, private.listed_payment_invoices (42P07). This file has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.listed_payment_invoices') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357364362.
-- Down: rollback_20270357364362_al3339_parked_payment_adoption.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- One row per listed payment without a gift in Core whose invoice the provider's
-- listing settled: the invoice it names, or null when it has none.
CREATE TABLE private.listed_payment_invoices (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  payment_intent text NOT NULL CHECK (payment_intent ~ '^pi_[A-Za-z0-9]+$'),
  invoice_id text CHECK (invoice_id ~ '^in_[A-Za-z0-9]+$'),
  PRIMARY KEY (account_id, payment_intent),
  FOREIGN KEY (tenant_id, account_id) REFERENCES public.payment_provider_accounts(tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE private.listed_payment_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.listed_payment_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard_isolation ON private.listed_payment_invoices TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.listed_payment_invoices FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT, UPDATE (invoice_id) ON private.listed_payment_invoices TO tenant_guard;

-- Whether a payment belongs to an invoice, so that only the invoice may record
-- it. True once the invoice has claimed it, and before that for any payment
-- that names an invoice the reducer has not answered 'not_recurring' as paid.
CREATE FUNCTION private.payment_awaits_invoice(p_tenant uuid, p_account text, p_mode boolean, p_pi text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.recurring_invoices i
     WHERE i.tenant_id = p_tenant AND i.provider_account_id = p_account AND i.livemode = p_mode AND i.pi_id = p_pi
  ) OR EXISTS (
    SELECT 1 FROM (
      SELECT e.raw_payload #>> '{data,object,payment_details,order_reference}' AS invoice_id
        FROM public.stripe_connect_events e
       WHERE e.tenant_id = p_tenant AND e.provider_account_id = p_account AND e.livemode = p_mode
         AND e.event_type = 'payment_intent.succeeded' AND e.raw_payload #>> '{data,object,id}' = p_pi
      UNION ALL
      SELECT l.invoice_id FROM private.listed_payment_invoices l
        JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
         AND l.payment_intent = p_pi
    ) named
    WHERE named.invoice_id ~ '^in_[A-Za-z0-9]+$'
      AND NOT EXISTS (
        SELECT 1 FROM public.stripe_connect_events paid
         WHERE paid.tenant_id = p_tenant AND paid.provider_account_id = p_account AND paid.livemode = p_mode
           AND paid.event_type = 'invoice.paid' AND paid.processing_status = 'processed'
           AND paid.processing_outcome ->> 'outcome' = 'not_recurring'
           AND paid.processing_outcome ->> 'invoice_id' = named.invoice_id
      )
  )
$$;
REVOKE ALL ON FUNCTION private.payment_awaits_invoice(uuid, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.payment_awaits_invoice(uuid, text, boolean, text) TO tenant_guard;

-- Whether a signed payment names no invoice but was made by a customer whose
-- monthly gifts Core bills on that account. It may be a renewal, so staff may
-- not record it as a one-time gift. An invoice that a listing named decides it
-- instead.
CREATE FUNCTION private.payment_of_monthly_customer(p_tenant uuid, p_account text, p_mode boolean, p_pi text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.stripe_connect_events e
      JOIN public.recurring_cohorts k ON k.tenant_id = e.tenant_id AND k.provider_account_id = e.provider_account_id
       AND k.livemode = e.livemode AND k.customer_id = e.raw_payload #>> '{data,object,customer}'
     WHERE e.tenant_id = p_tenant AND e.provider_account_id = p_account AND e.livemode = p_mode
       AND e.event_type = 'payment_intent.succeeded' AND e.raw_payload #>> '{data,object,id}' = p_pi
       AND (e.raw_payload #>> '{data,object,payment_details,order_reference}' ~ '^in_[A-Za-z0-9]+$') IS NOT TRUE
  ) AND NOT EXISTS (
    SELECT 1 FROM private.listed_payment_invoices l
      JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
     WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
       AND l.payment_intent = p_pi AND l.invoice_id IS NOT NULL
  )
$$;
REVOKE ALL ON FUNCTION private.payment_of_monthly_customer(uuid, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.payment_of_monthly_customer(uuid, text, boolean, text) TO tenant_guard;

-- Why a listed payment may not be adopted yet, as the command's hint, or null. A
-- listing carries no metadata, so any payment operation that names the payment,
-- or is open and has not learned its own payment, may own a payment with no
-- intake. An intake's own open operation decides that intake.
CREATE FUNCTION private.parked_snapshot_refusal(p_tenant uuid, p_account text, p_mode boolean, p_source uuid, p_pi text)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM public.donation_saga_outbox o
        LEFT JOIN public.donations d ON d.tenant_id = o.tenant_id AND d.id = o.donation_id
       WHERE o.tenant_id = p_tenant AND o.provider_account_ref = p_account AND o.livemode = p_mode
         AND o.kind = 'provider_request' AND o.request_kind = 'create_payment'
         AND CASE WHEN p_source IS NOT NULL
               THEN o.donation_id = p_source AND o.status IN ('queued', 'sending', 'retry_wait')
               ELSE p_pi IN (o.provider_object_id, d.stripe_payment_intent_id)
                 OR (o.status IN ('queued', 'sending', 'retry_wait', 'parked', 'dead_letter')
                   AND coalesce(o.provider_object_id, d.stripe_payment_intent_id) IS NULL)
             END
    ) THEN 'PARKED_OPERATION_OPEN'
    WHEN p_source IS NULL AND NOT EXISTS (
      SELECT 1 FROM private.listed_payment_invoices l
        JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
         AND l.payment_intent = p_pi
    ) THEN 'PARKED_INVOICE_UNKNOWN'
  END
$$;
REVOKE ALL ON FUNCTION private.parked_snapshot_refusal(uuid, text, boolean, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.parked_snapshot_refusal(uuid, text, boolean, uuid, text) TO tenant_guard;

-- The listed payment and binding an open reconciliation case would be adopted
-- from, or no row wherever tenant_guard.resolve_parked_provider_work would
-- refuse the adoption before it reads its allocations.
CREATE FUNCTION private.parked_case_snapshot_evidence(p_tenant uuid,p_case uuid)
RETURNS TABLE(obj jsonb,binding_id uuid) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE c record; v_entity uuid; v_binding uuid; v_status text; v_intake_pi text; o jsonb; v_pi text;
BEGIN
 SELECT x.donation_id,x.provider_account_ref,x.livemode INTO c FROM public.payment_event_cases x
  WHERE x.tenant_id=p_tenant AND x.id=p_case AND x.provenance='reconciliation' AND x.event_id IS NULL
    AND x.resolved_at IS NULL;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT a.legal_entity_id INTO v_entity FROM public.payment_provider_accounts a
  WHERE a.tenant_id=p_tenant AND a.provider_account_id=c.provider_account_ref AND a.livemode=c.livemode;
 IF NOT FOUND THEN RETURN; END IF;
 IF c.donation_id IS NULL THEN
   SELECT b.id INTO v_binding FROM public.payment_account_bindings b
    WHERE b.tenant_id=p_tenant AND b.provider_account_ref=c.provider_account_ref AND b.livemode=c.livemode
      AND b.legal_entity_id=v_entity ORDER BY b.version DESC,b.id LIMIT 1;
 ELSE
   SELECT d.payment_account_binding_id,d.stripe_payment_intent_id INTO v_binding,v_intake_pi FROM public.donations d
    WHERE d.tenant_id=p_tenant AND d.id=c.donation_id AND d.provider_account_ref=c.provider_account_ref AND d.livemode=c.livemode;
   IF NOT FOUND THEN RETURN; END IF;
 END IF;
 SELECT b.status INTO v_status FROM public.payment_account_bindings b WHERE b.tenant_id=p_tenant AND b.id=v_binding;
 IF (v_status IN ('pending','active','restricted')) IS NOT TRUE THEN RETURN; END IF;
 o:=private.parked_case_snapshot(p_tenant,p_case,c.provider_account_ref,c.livemode);
 v_pi:=o->>'id';
 IF (v_intake_pi IS NOT NULL AND v_intake_pi<>v_pi)
   OR EXISTS (SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant AND r.outcome='adopted'
     AND r.provider_account_ref=c.provider_account_ref AND r.livemode=c.livemode AND r.payment_object_id=v_pi)
   OR private.parked_decision_operation(p_tenant,c.provider_account_ref,c.livemode,c.donation_id,o) IS NOT NULL
   OR private.payment_awaits_invoice(p_tenant,c.provider_account_ref,c.livemode,v_pi)
   OR private.parked_snapshot_refusal(p_tenant,c.provider_account_ref,c.livemode,c.donation_id,v_pi) IS NOT NULL
   OR EXISTS (SELECT 1 FROM public.donations d WHERE d.tenant_id=p_tenant AND d.intake_format='line_based'
     AND d.provider_account_ref=c.provider_account_ref AND d.livemode=c.livemode AND d.stripe_payment_intent_id=v_pi
     AND d.id IS DISTINCT FROM c.donation_id)
   OR EXISTS (SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant AND s.donation_id=c.donation_id)
   OR EXISTS (SELECT 1 FROM public.payment_observations p WHERE p.tenant_id=p_tenant
     AND p.provider_account_ref=c.provider_account_ref AND p.livemode=c.livemode AND p.payment_object_id=v_pi
     AND p.effect_kind='succeeded')
   OR EXISTS (SELECT 1 FROM public.gift_disputes q WHERE q.tenant_id=p_tenant AND q.donation_id=c.donation_id
     AND q.provider_account_ref=c.provider_account_ref AND q.livemode=c.livemode AND q.payment_intent_id=v_pi
     HAVING bool_or(q.currency IS DISTINCT FROM (o->>'currency'))
       OR sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)>(o->>'amount_received')::bigint)
   OR EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=p_tenant AND f.donation_id=c.donation_id)
   OR EXISTS (SELECT 1 FROM public.contribution_refund_attempts a WHERE a.tenant_id=p_tenant AND a.donation_id=c.donation_id) THEN
   RETURN;
 END IF;
 obj:=o; binding_id:=v_binding;
 RETURN NEXT;
EXCEPTION WHEN SQLSTATE '55000' THEN
 RETURN;
END $$;
REVOKE ALL ON FUNCTION private.parked_case_snapshot_evidence(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_case_snapshot_evidence(uuid,uuid) TO tenant_guard;


-- The comparison keeps the listed reference. An awaited payment is no unmatched
-- payment: it gets the missing-effect case, after that case's hour, unless its
-- invoice has claimed it or staff already have or dismissed a case for it.
-- The queue and the destination lookup offer no adoption for such a case. The
-- queue shows a listed payment's status and collection, never an event id. It
-- also says when staff can dismiss an event's payment that must not be adopted.
DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz)'::regprocedure,
$old$    v_pi := v_payment ->> 'id';
$old$,
$new$    IF v_payment ? 'invoice_reference'
       AND (v_payment -> 'invoice_reference' = 'null'::JSONB
            OR v_payment ->> 'invoice_reference' ~ '^in_[A-Za-z0-9]+$') IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'A payment that states its invoice names one, or null when it has none.';
    END IF;

    v_pi := v_payment ->> 'id';
$new$),
    ('private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz)'::regprocedure,
$old$      IF NOT v_found THEN
        v_kind := 'unmatched_payment';
      ELSIF$old$,
$new$      IF NOT v_found THEN
        IF v_payment ? 'invoice_reference' THEN
          INSERT INTO private.listed_payment_invoices AS l (tenant_id, account_id, payment_intent, invoice_id)
          VALUES (p_tenant_id, p_account_id, v_pi, v_payment ->> 'invoice_reference')
          ON CONFLICT (account_id, payment_intent) DO UPDATE SET invoice_id = EXCLUDED.invoice_id
            WHERE l.invoice_id IS NULL AND EXCLUDED.invoice_id IS NOT NULL;
        END IF;
        IF NOT private.payment_awaits_invoice(p_tenant_id, p_account, false, v_pi) THEN
          v_kind := 'unmatched_payment';
        ELSIF v_since <= v_now - INTERVAL '1 hour'
          AND NOT EXISTS (
            SELECT 1 FROM public.recurring_invoices AS i
             WHERE i.tenant_id = p_tenant_id AND i.provider_account_id = p_account
               AND i.livemode = false AND i.pi_id = v_pi)
          AND NOT EXISTS (
            SELECT 1 FROM public.payment_event_cases AS c
             WHERE c.tenant_id = p_tenant_id AND c.provenance = 'reconciliation' AND c.kind = 'unmatched_payment'
               AND c.provider_account_ref = p_account AND c.livemode = false AND c.payment_object_id = v_pi) THEN
          v_kind := 'effect_missing_in_core';
        END IF;
      ELSIF$new$),
    ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
$old$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
$old$,
$new$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
    AND (p_kind<>'event_case' OR NOT private.payment_awaits_invoice(p_tenant,i.provider_account_ref,i.livemode,i.case_pi))
    AND (p_kind<>'event_case' OR i.donation_id IS NOT NULL OR NOT private.payment_of_monthly_customer(p_tenant,i.provider_account_ref,i.livemode,i.case_pi))
$new$),
    ('private.parked_work_page(uuid,timestamptz,uuid,integer)'::regprocedure,
$old$  CROSS JOIN LATERAL (SELECT proof.obj) verified$old$,
$new$  CROSS JOIN LATERAL (SELECT coalesce(proof.obj,CASE WHEN p.kind='event_case' AND c.provenance='reconciliation'
    THEN (SELECT s.obj FROM private.parked_case_snapshot_evidence(p_tenant,p.id) s) END) AS obj) verified$new$),
    ('private.parked_work_page(uuid,timestamptz,uuid,integer)'::regprocedure,
$old$   'evidenceStatus',verified.obj->>'status',
$old$,
$new$   'canDismiss',CASE WHEN c.kind='unmatched_payment' AND c.provenance='event' AND c.donation_id IS NULL
     AND (private.payment_awaits_invoice(p_tenant,coalesce(c.provider_account_ref,e.provider_account_id),coalesce(c.livemode,e.livemode),c.payment_object_id)
       OR private.payment_of_monthly_customer(p_tenant,coalesce(c.provider_account_ref,e.provider_account_id),coalesce(c.livemode,e.livemode),c.payment_object_id)) THEN true END,
   'evidenceStatus',verified.obj->>'status',
$new$)
  ) AS edits(target, needle, replacement) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- The adoption command refuses an awaited payment, whichever evidence the caller
-- names, and a signed payment of a monthly customer. It dismisses an event's
-- unmatched payment only for those two reasons. A payment event that omits a reference the listing stated goes the same way as
-- one that names it, so it opens no case of its own. An adoption from a listing
-- also waits for whatever may still own the payment, and the destination lookup
-- takes no event for exactly the cases the queue offers that way.
DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$ v_target:=v_source;
 IF p_action IN ('retry','abandon') THEN$old$,
$new$ IF p_kind='event_case' AND private.payment_awaits_invoice(p_tenant_id,v_account,v_mode,pi) THEN
   RAISE EXCEPTION 'This payment belongs to an invoice' USING ERRCODE='55000', HINT='PARKED_PAYMENT_AWAITS_INVOICE';
 END IF;
 IF p_kind='event_case' AND v_source IS NULL AND private.payment_of_monthly_customer(p_tenant_id,v_account,v_mode,pi) THEN
   RAISE EXCEPTION 'This payment may belong to a monthly gift' USING ERRCODE='55000', HINT='PARKED_PAYMENT_MONTHLY_CUSTOMER';
 END IF;
 v_target:=v_source;
 IF p_action IN ('retry','abandon') THEN$new$),
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$v_live_binding text; v_entity uuid;$old$,
$new$v_live_binding text; v_entity uuid; v_refusal text;$new$),
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$     RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='55000';
   END IF;
 END IF;
 IF v_proof IS NOT NULL THEN
   obj:=$old$,
$new$     RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='55000';
   END IF;
   v_refusal:=private.parked_snapshot_refusal(p_tenant_id,v_account,v_mode,v_source,pi);
   IF v_refusal IS NOT NULL THEN
     RAISE EXCEPTION '%',CASE v_refusal WHEN 'PARKED_OPERATION_OPEN' THEN 'Resolve the open payment operation first'
       ELSE 'The provider listing has not shown whether this payment has an invoice' END USING ERRCODE='55000', HINT=v_refusal;
   END IF;
 END IF;
 IF v_proof IS NOT NULL THEN
   obj:=$new$),
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$(ec.provenance='reconciliation' OR ec.kind='payment_contradiction') THEN$old$,
$new$(ec.provenance='reconciliation' OR ec.kind='payment_contradiction'
   OR (ec.kind='unmatched_payment' AND v_source IS NULL AND (private.payment_awaits_invoice(p_tenant_id,v_account,v_mode,ec.payment_object_id)
     OR private.payment_of_monthly_customer(p_tenant_id,v_account,v_mode,ec.payment_object_id)))) THEN$new$),
    ('tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])'::regprocedure,
$old$p_id IS NOT NULL AND p_event IS NOT NULL AND p_generation>=0$old$,
$new$p_id IS NOT NULL AND (p_event IS NOT NULL OR p_kind='event_case') AND p_generation>=0$new$),
    ('tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])'::regprocedure,
$old$   FROM private.parked_item_evidence(ctx.tenant_id,p_kind,p_id) proof$old$,
$new$   FROM (SELECT v.event_id,v.obj,v.source_id,v.binding_id FROM private.parked_item_evidence(ctx.tenant_id,p_kind,p_id) v
          WHERE p_event IS NOT NULL
         UNION ALL
         SELECT NULL::uuid,s.obj,c.donation_id,s.binding_id FROM public.payment_event_cases c
           CROSS JOIN private.parked_case_snapshot_evidence(ctx.tenant_id,c.id) s
          WHERE p_event IS NULL AND p_kind='event_case' AND c.tenant_id=ctx.tenant_id AND c.id=p_id) proof$new$),
    ('tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])'::regprocedure,
$old$  WHERE proof.event_id=p_event AND$old$,
$new$  WHERE proof.event_id IS NOT DISTINCT FROM p_event AND$new$),
    ('tenant_guard.apply_payment_outcome(uuid,uuid,integer)'::regprocedure,
$old$          OR EXISTS (
            SELECT 1
              FROM public.recurring_invoices AS ri
             WHERE ri.tenant_id = p_tenant_id
               AND ri.provider_account_id = v_event.provider_account_id
               AND ri.livemode = v_event.livemode
               AND ri.pi_id = v_event.raw_payload #>> '{data,object,id}'
          )) THEN$old$,
$new$          OR private.payment_awaits_invoice(p_tenant_id, v_event.provider_account_id,
               v_event.livemode, v_event.raw_payload #>> '{data,object,id}')) THEN$new$)
  ) AS edits(target, needle, replacement) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
