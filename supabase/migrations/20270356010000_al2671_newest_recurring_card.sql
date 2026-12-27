-- AL-2671 (foundation review FR-54): a monthly gift shows the newest details
-- of the card that pays it, whichever order the provider's events arrive in.
--
-- tenant_guard.apply_invoice stores the payment method of a paid invoice
-- through private.record_recurring_card. The invoice is read from the
-- provider before the account is claimed, so a card event can be applied
-- between that read and its use, and the read is then the older report. Two
-- of those cases stored the older details:
--   - the card event has the payment's own second, because only a later
--     second counted as newer;
--   - the gift had no card yet, or another one. The card event then matched
--     no gift, and nothing compared the read with it afterwards.
--
-- The function now looks up the newest applied card event of this payment
-- method. For a paid invoice, a card event of the payment's own second is the
-- newer report too. When there is one, a gift that already shows this card
-- keeps it, as before, and a gift that takes this card from the payment takes
-- the event's details. The lookup reads the index 20270356005000 built, and
-- the provider account stays claimed while it runs.
--
-- Only what a donor sees of the card changes: no charge reads these columns.
-- The signature, owner, marks and grants are unchanged, and no stored card is
-- corrected.
--
-- Locks: metadata only, on the one replaced function. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery. A second run does not fail: CREATE OR REPLACE FUNCTION writes the
-- same definition again and changes nothing else, so after a run lost between
-- its COMMIT and its ledger row a fresh dispatch is safe. This file has
-- committed when this read-only check is true (false, never an error, before
-- it has):
--   SELECT position('v_newer' IN pg_catalog.pg_get_functiondef(
--            'private.record_recurring_card(uuid,uuid,uuid,timestamptz,jsonb,boolean)'::regprocedure)) > 0
--     AS committed;
-- To repair the ledger instead, follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing", with this check and
-- this file's version, 20270356010000.
--
-- Down: rollback_20270356010000_al2671_newest_recurring_card.sql
-- restores the definition in force before this file, as 20270271040000 wrote
-- it.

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
  v_newer jsonb;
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

  SELECT e.raw_payload #> '{data,object}'
    INTO v_newer
    FROM public.stripe_connect_events AS e
   WHERE e.tenant_id = p_tenant
     AND e.provider_account_id = c.provider_account_id
     AND e.livemode = c.livemode
     AND e.event_type IN ('payment_method.updated', 'payment_method.automatically_updated')
     AND e.processing_status = 'processed'
     AND e.id <> p_event
     AND e.event_created_at >= p_at
     AND (p_paid OR e.event_created_at > p_at)
     AND e.raw_payload #>> '{data,object,id}' = v_pm
   ORDER BY e.event_created_at DESC, e.processed_at DESC
   LIMIT 1;
  IF v_newer IS NOT NULL THEN
    SELECT * INTO card FROM private.recurring_card(v_newer);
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
       OR (v_same AND v_newer IS NOT NULL)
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
