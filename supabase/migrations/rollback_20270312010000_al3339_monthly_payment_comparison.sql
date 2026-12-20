-- Down for 20270312010000_al3339_monthly_payment_comparison.sql. Preserves all cases, decisions and gifts.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Do not reopen one-time adoption by dropping evidence already collected.
-- A role subject to RLS must fail instead of mistaking hidden rows for none.
SET LOCAL row_security = off;
LOCK TABLE private.listed_invoice_payment_refs IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM private.listed_invoice_payment_refs) THEN
    RAISE EXCEPTION 'Listed invoice references exist, repair forward' USING ERRCODE='55000';
  END IF;
END $guard$;

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
   ('private.compare_bound_payment(uuid,uuid,text,uuid,uuid,jsonb,timestamptz)'::regprocedure,
    $old$      IF NOT v_found THEN
        v_kind := 'unmatched_payment';
      ELSIF v_received <> v_intake.amount OR v_currency <> v_intake.currency THEN$old$,
    $new$      IF NOT v_found AND v_payment->>'invoice_reference' IS NOT NULL THEN
        INSERT INTO private.listed_invoice_payment_refs(tenant_id,pi_id,inv_row_id)
        SELECT p_tenant_id,v_pi,i.id FROM public.recurring_invoices i
         WHERE i.tenant_id=p_tenant_id AND i.provider_account_id=p_account AND NOT i.livemode
           AND i.invoice_id=v_payment->>'invoice_reference'
        ON CONFLICT DO NOTHING;
      END IF;
      IF NOT v_found AND NOT private.is_monthly_payment(p_tenant_id,p_account,false,v_pi) THEN
        v_kind := 'unmatched_payment';
      ELSIF NOT v_found AND EXISTS (
        SELECT FROM public.payment_event_cases c
         WHERE c.tenant_id=p_tenant_id AND c.provenance='reconciliation'
           AND c.provider_account_ref=p_account AND NOT c.livemode AND c.payment_object_id=v_pi
           AND c.kind='unmatched_payment' AND c.resolved_at IS NULL
      ) THEN
        RETURN NULL;
      ELSIF v_found AND (v_received <> v_intake.amount OR v_currency <> v_intake.currency) THEN$new$),
   ('private.parked_case_snapshot(uuid,uuid,text,boolean)'::regprocedure,
    $old$ o:=c.provider_object;$old$,
    $new$ o:=c.provider_object;
 IF private.is_monthly_payment(p_tenant,p_account,p_mode,c.payment_object_id) THEN
   RAISE EXCEPTION 'Monthly payments require invoice review' USING ERRCODE='55000';
 END IF;$new$),
   ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
    $old$  WHERE (i.case_event IS NULL OR s.id=i.case_event)$old$,
    $new$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
    AND (p_kind<>'event_case' OR NOT private.is_monthly_payment(
      p_tenant,i.provider_account_ref,i.livemode,i.case_pi))$new$)
  ) AS edits(target, replacement, needle) LOOP
    body:=pg_catalog.pg_get_functiondef(edit.target);
    IF length(body)-length(replace(body,edit.needle,''))<>length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %',edit.target;
    END IF;
    EXECUTE replace(body,edit.needle,edit.replacement);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
   ('tenant_guard.apply_payment_outcome(uuid,uuid,integer)'::regprocedure,
    $old$     AND ((v_event.raw_payload #>> '{data,object,payment_details,order_reference}') ~ '^in_[A-Za-z0-9]+$'$old$,
    $new$     AND ((v_event.raw_payload #>> '{data,object,payment_details,order_reference}') ~ '^in_[A-Za-z0-9]+$'
          OR (v_event.event_type='payment_intent.succeeded' AND private.is_monthly_payment(
            p_tenant_id,v_event.provider_account_id,v_event.livemode,v_event.raw_payload#>>'{data,object,id}'))$new$),
   ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
    $old$   IF obj IS NULL THEN RAISE EXCEPTION 'Verified payment evidence required' USING ERRCODE='55000'; END IF;$old$,
    $new$   IF obj IS NULL THEN RAISE EXCEPTION 'Verified payment evidence required' USING ERRCODE='55000'; END IF;
   IF p_kind='event_case' AND p_action='adopt' AND private.is_monthly_payment(
       p_tenant_id,v_account,v_mode,pi) THEN
     RAISE EXCEPTION 'Monthly payments require invoice review' USING ERRCODE='55000';
   END IF;$new$)
  ) AS edits(target, replacement, needle) LOOP
    body:=pg_catalog.pg_get_functiondef(edit.target);
    IF length(body)-length(replace(body,edit.needle,''))<>length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %',edit.target;
    END IF;
    EXECUTE replace(body,edit.needle,edit.replacement);
  END LOOP;
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DROP FUNCTION private.is_monthly_payment(uuid,text,boolean,text);
DROP TABLE private.listed_invoice_payment_refs;
COMMIT;
