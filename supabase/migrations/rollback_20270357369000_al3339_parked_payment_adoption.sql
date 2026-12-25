-- Down for 20270357369000_al3339_parked_payment_adoption.sql. Restores the
-- previous text of the patched functions, with the same owners and grants, and
-- drops private.payment_awaits_invoice and private.listed_payment_invoices.
-- Every case, decision, gift and event stays. The dropped rows are provider
-- references that the next comparison lists again after a new apply.
-- After this, staff can again adopt a monthly payment as a one-time gift.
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
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$ v_target:=v_source;
 IF p_action IN ('retry','abandon') THEN$old$,
$new$ IF p_kind='event_case' AND private.payment_awaits_invoice(p_tenant_id,v_account,v_mode,pi) THEN
   RAISE EXCEPTION 'This payment belongs to an invoice' USING ERRCODE='55000', HINT='PARKED_PAYMENT_AWAITS_INVOICE';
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
    ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
$old$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
$old$,
$new$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
    AND (p_kind<>'event_case' OR NOT private.payment_awaits_invoice(p_tenant,i.provider_account_ref,i.livemode,i.case_pi))
$new$),
    ('private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz)'::regprocedure,
$old$      IF NOT v_found THEN
        v_kind := 'unmatched_payment';
      ELSIF$old$,
$new$      IF NOT v_found THEN
        IF v_payment ? 'invoice_reference' THEN
          INSERT INTO private.listed_payment_invoices (tenant_id, account_id, payment_intent, invoice_id)
          VALUES (p_tenant_id, p_account_id, v_pi, v_payment ->> 'invoice_reference')
          ON CONFLICT (account_id, payment_intent) DO NOTHING;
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
       AND (v_payment ->> 'invoice_reference' ~ '^in_[A-Za-z0-9]+$') IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'A payment that states its invoice names an invoice.';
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

DROP FUNCTION private.payment_awaits_invoice(uuid, text, boolean, text);
DROP TABLE private.listed_payment_invoices;

COMMIT;
