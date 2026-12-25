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
-- No existing row changes. The new table is empty and holds only listed
-- payments Core has no gift for. Its keys take a brief SHARE ROW EXCLUSIVE lock
-- on public.tenants and public.payment_provider_accounts; function DDL locks
-- catalog objects only.
-- Apply before the worker. The previous worker sends no reference, which reads
-- as "not stated"; signed events still protect those payments.
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE, private.listed_payment_invoices (42P07). This file has committed when
-- this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regclass('private.listed_payment_invoices') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357369000.
-- Down: rollback_20270357369000_al3339_parked_payment_adoption.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE private.listed_payment_invoices (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL,
  payment_intent text NOT NULL CHECK (payment_intent ~ '^pi_[A-Za-z0-9]+$'),
  invoice_id text NOT NULL CHECK (invoice_id ~ '^in_[A-Za-z0-9]+$'),
  PRIMARY KEY (account_id, payment_intent),
  FOREIGN KEY (tenant_id, account_id) REFERENCES public.payment_provider_accounts(tenant_id, id) ON DELETE CASCADE
);
ALTER TABLE private.listed_payment_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.listed_payment_invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_guard_isolation ON private.listed_payment_invoices TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.listed_payment_invoices FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON private.listed_payment_invoices TO tenant_guard;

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


-- The comparison keeps the listed reference. An awaited payment is no unmatched
-- payment: it gets the missing-effect case, after that case's hour, unless its
-- invoice has claimed it or staff already have or dismissed a case for it.
-- The queue and the destination lookup offer no adoption for such a case.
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
       AND (v_payment ->> 'invoice_reference' ~ '^in_[A-Za-z0-9]+$') IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'A payment that states its invoice names an invoice.';
    END IF;

    v_pi := v_payment ->> 'id';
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
    ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
$old$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
$old$,
$new$  WHERE (i.case_event IS NULL OR s.id=i.case_event)
    AND (p_kind<>'event_case' OR NOT private.payment_awaits_invoice(p_tenant,i.provider_account_ref,i.livemode,i.case_pi))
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

-- The adoption command refuses it, whichever evidence the caller names. A
-- payment event that omits a reference the listing stated goes the same way as
-- one that names it, so it opens no case of its own.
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
 v_target:=v_source;
 IF p_action IN ('retry','abandon') THEN$new$),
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
