-- AL-3339. A PaymentIntent can arrive before its monthly invoice is paid in Core.
-- An invoice reference can prevent one-time adoption but cannot settle an
-- invoice. Only apply_invoice records a monthly gift. No changes to existing rows.
-- EXPAND-EXCEPTION: REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. issue=AL-3339
-- Check: SELECT to_regprocedure('private.is_monthly_payment(uuid,text,boolean,text)') IS NOT NULL;
-- Down: rollback_20270312010000_al3339_monthly_payment_comparison.sql. Repair forward after a listing records an invoice reference.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The listing can precede a signed event or a case. Keep its routing hint
-- even during the missing-effect grace period. Never write it to pi_id on the
-- invoice, which requires the paid invoice's own expanded payment evidence.
CREATE TABLE private.listed_invoice_payment_refs (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  pi_id text NOT NULL CHECK (pi_id ~ '^pi_[A-Za-z0-9]+$'),
  inv_row_id uuid NOT NULL,
  PRIMARY KEY (tenant_id,pi_id,inv_row_id),
  FOREIGN KEY (tenant_id,inv_row_id) REFERENCES public.recurring_invoices(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX listed_invoice_payment_refs_invoice ON private.listed_invoice_payment_refs(tenant_id,inv_row_id);
ALTER TABLE private.listed_invoice_payment_refs ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.listed_invoice_payment_refs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard_isolation ON private.listed_invoice_payment_refs TO tenant_guard
 USING (tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK (tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.listed_invoice_payment_refs FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT SELECT,INSERT ON private.listed_invoice_payment_refs TO tenant_guard;

-- A different delivery can omit the reference. Check the local invoice in
-- the same organization, provider account and mode for every source.
CREATE FUNCTION private.is_monthly_payment(
  p_tenant uuid, p_account text, p_mode boolean, p_pi text
) RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT FROM public.recurring_invoices i
     WHERE i.tenant_id=p_tenant AND i.provider_account_id=p_account AND i.livemode=p_mode
       AND i.pi_id=p_pi
  ) OR EXISTS (
    SELECT FROM private.listed_invoice_payment_refs r
      JOIN public.recurring_invoices i ON i.tenant_id=r.tenant_id AND i.id=r.inv_row_id
     WHERE r.tenant_id=p_tenant AND r.pi_id=p_pi AND i.provider_account_id=p_account AND i.livemode=p_mode
  ) OR EXISTS (
    SELECT FROM public.stripe_connect_events e
      JOIN public.recurring_invoices i ON i.tenant_id=e.tenant_id
        AND i.provider_account_id=e.provider_account_id AND i.livemode=e.livemode
        AND i.invoice_id=e.raw_payload#>>'{data,object,payment_details,order_reference}'
     WHERE e.tenant_id=p_tenant AND e.provider_account_id=p_account AND e.livemode=p_mode
       AND e.event_type='payment_intent.succeeded' AND e.raw_payload#>>'{data,object,id}'=p_pi
       AND private.parked_payment_proof(p_tenant,e.id,p_account,p_mode) IS NOT NULL
  )
$$;
REVOKE ALL ON FUNCTION private.is_monthly_payment(uuid,text,boolean,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.is_monthly_payment(uuid,text,boolean,text) TO tenant_guard;

-- Use the existing missing-effect grace period for referenced payments.
-- Recheck adoption even for cases opened before the reference arrived.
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
  ) AS edits(target, needle, replacement) LOOP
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
  ) AS edits(target, needle, replacement) LOOP
    body:=pg_catalog.pg_get_functiondef(edit.target);
    IF length(body)-length(replace(body,edit.needle,''))<>length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %',edit.target;
    END IF;
    EXECUTE replace(body,edit.needle,edit.replacement);
  END LOOP;
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
