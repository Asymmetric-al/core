-- Rollback of 20270356010000_al2671_newest_recurring_card.sql:
-- private.record_recurring_card returns to the definition 20270271040000
-- wrote, with its owner, marks and grants unchanged. A paid invoice read
-- before a card event can again store the older details of the card, when both
-- have one second or the gift did not show that card yet. No row changes in
-- either direction.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.record_recurring_card(p_tenant uuid, p_cohort uuid, p_event uuid, p_at timestamptz, p_method jsonb, p_paid boolean)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c record;
  card record;
  v_pm text := p_method ->> 'id';
  v_same boolean;
BEGIN
  IF (v_pm ~ '^pm_[A-Za-z0-9]+$') IS NOT TRUE THEN
    RETURN false;
  END IF;

  SELECT x.group_id, x.provider_account_id, x.livemode, x.default_pm_id,
         x.pm_brand, x.pm_last4, x.pm_exp_month, x.pm_exp_year
    INTO STRICT c
    FROM public.recurring_cohorts AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_cohort;
  SELECT * INTO card FROM private.recurring_card(p_method);
  v_same := c.default_pm_id IS NOT DISTINCT FROM v_pm;

  IF v_same AND (card.last4 IS NULL
       OR (c.pm_brand, c.pm_last4, c.pm_exp_month, c.pm_exp_year)
          IS NOT DISTINCT FROM (card.brand, card.last4, card.exp_month, card.exp_year)) THEN
    RETURN false;
  END IF;
  IF NOT v_same AND NOT p_paid THEN
    RETURN false;
  END IF;

  -- Order comes from what Core already keeps: when a card change was
  -- confirmed, when the provider reported a later payment, and when it
  -- reported this payment method again.
  IF (NOT v_same OR c.pm_last4 IS NOT NULL) AND (
       EXISTS (
         SELECT FROM public.recurring_provider_ops AS o
          WHERE o.tenant_id = p_tenant
            AND o.cohort_id = p_cohort
            AND o.request_kind = 'set_payment_method'
            AND o.status = 'linked'
            AND o.updated_at >= p_at)
       OR EXISTS (
         SELECT FROM public.recurring_invoice_effects AS fx
           JOIN public.recurring_invoices AS i ON i.tenant_id = fx.tenant_id AND i.id = fx.inv_row_id
            AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
          WHERE fx.tenant_id = p_tenant
            AND i.group_id = c.group_id
            AND fx.effect_kind = 'paid'
            AND fx.event_id <> p_event
            AND fx.provider_at > p_at)
       OR (v_same AND EXISTS (
         SELECT FROM public.stripe_connect_events AS e
          WHERE e.tenant_id = p_tenant
            AND e.provider_account_id = c.provider_account_id
            AND e.livemode = c.livemode
            AND e.event_type IN ('payment_method.updated', 'payment_method.automatically_updated')
            AND e.processing_status = 'processed'
            AND e.id <> p_event
            AND e.event_created_at > p_at
            AND e.raw_payload #>> '{data,object,id}' = v_pm))
     ) THEN
    RETURN false;
  END IF;

  UPDATE public.recurring_cohorts AS x
     SET default_pm_id = v_pm,
         pm_brand = card.brand,
         pm_last4 = card.last4,
         pm_exp_month = card.exp_month,
         pm_exp_year = card.exp_year,
         updated_at = pg_catalog.clock_timestamp()
   WHERE x.tenant_id = p_tenant
     AND x.id = p_cohort;
  RETURN true;
END;
$$;

COMMIT;
