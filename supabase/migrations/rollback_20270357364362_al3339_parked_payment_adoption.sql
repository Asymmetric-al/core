-- Down for 20270357364362_al3339_parked_payment_adoption.sql. Restores the
-- previous text of the patched functions, with the same owners and grants, and
-- drops private.parked_case_snapshot_evidence, private.parked_snapshot_refusal,
-- private.payment_of_monthly_customer, private.payment_awaits_invoice and
-- private.listed_payment_invoices.
-- Every case, decision, gift and event stays. The dropped rows are provider
-- references that the next comparison lists again after a new apply.
-- After this, staff can again adopt a monthly payment as a one-time gift, and
-- the screen no longer offers adoption for a payment whose event never arrived.
-- Roll back the admin app first.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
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
               v_event.livemode, v_event.raw_payload #>> '{data,object,id}')) THEN$new$),
    ('tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])'::regprocedure,
$old$  WHERE proof.event_id=p_event AND$old$,
$new$  WHERE proof.event_id IS NOT DISTINCT FROM p_event AND$new$),
    ('tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])'::regprocedure,
$old$   FROM private.parked_item_evidence(ctx.tenant_id,p_kind,p_id) proof$old$,
$new$   FROM (SELECT v.event_id,v.obj,v.source_id,v.binding_id FROM private.parked_item_evidence(ctx.tenant_id,p_kind,p_id) v
          WHERE p_event IS NOT NULL
         UNION ALL
         SELECT NULL::uuid,s.obj,c.donation_id,s.binding_id FROM public.payment_event_cases c
           CROSS JOIN private.parked_case_snapshot_evidence(ctx.tenant_id,c.id) s
          WHERE p_event IS NULL AND p_kind='event_case' AND c.tenant_id=ctx.tenant_id AND c.id=p_id) proof$new$),
    ('tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[])'::regprocedure,
$old$p_id IS NOT NULL AND p_event IS NOT NULL AND p_generation>=0$old$,
$new$p_id IS NOT NULL AND (p_event IS NOT NULL OR p_kind='event_case') AND p_generation>=0$new$),
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$(ec.provenance='reconciliation' OR ec.kind='payment_contradiction') THEN$old$,
$new$(ec.provenance='reconciliation' OR ec.kind='payment_contradiction'
   OR (ec.kind='unmatched_payment' AND v_source IS NULL AND (private.payment_awaits_invoice(p_tenant_id,v_account,v_mode,ec.payment_object_id)
     OR private.payment_of_monthly_customer(p_tenant_id,v_account,v_mode,ec.payment_object_id)))) THEN$new$),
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
$old$v_live_binding text; v_entity uuid;$old$,
$new$v_live_binding text; v_entity uuid; v_refusal text;$new$),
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
 IF p_action IN ('retry','abandon') THEN$new$)
  ) AS edits(target, replacement, needle) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('private.parked_work_page(uuid,timestamptz,uuid,integer)'::regprocedure,
$old$   'evidenceStatus',verified.obj->>'status',
$old$,
$new$   'canDismiss',CASE WHEN c.kind='unmatched_payment' AND c.provenance='event' AND c.donation_id IS NULL
     AND (private.payment_awaits_invoice(p_tenant,coalesce(c.provider_account_ref,e.provider_account_id),coalesce(c.livemode,e.livemode),c.payment_object_id)
       OR private.payment_of_monthly_customer(p_tenant,coalesce(c.provider_account_ref,e.provider_account_id),coalesce(c.livemode,e.livemode),c.payment_object_id)) THEN true END,
   'evidenceStatus',verified.obj->>'status',
$new$),
    ('private.parked_work_page(uuid,timestamptz,uuid,integer)'::regprocedure,
$old$  CROSS JOIN LATERAL (SELECT proof.obj) verified$old$,
$new$  CROSS JOIN LATERAL (SELECT coalesce(proof.obj,CASE WHEN p.kind='event_case' AND c.provenance='reconciliation'
    THEN (SELECT s.obj FROM private.parked_case_snapshot_evidence(p_tenant,p.id) s) END) AS obj) verified$new$),
    ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
$old$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
$old$,
$new$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
    AND (p_kind<>'event_case' OR NOT private.payment_awaits_invoice(p_tenant,i.provider_account_ref,i.livemode,i.case_pi))
    AND (p_kind<>'event_case' OR i.donation_id IS NOT NULL OR NOT private.payment_of_monthly_customer(p_tenant,i.provider_account_ref,i.livemode,i.case_pi))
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
$new$)
  ) AS edits(target, replacement, needle) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

DROP FUNCTION private.parked_case_snapshot_evidence(uuid, uuid);
DROP FUNCTION private.parked_snapshot_refusal(uuid, text, boolean, uuid, text);
DROP FUNCTION private.payment_of_monthly_customer(uuid, text, boolean, text);
DROP FUNCTION private.payment_awaits_invoice(uuid, text, boolean, text);
DROP TABLE private.listed_payment_invoices;

COMMIT;
