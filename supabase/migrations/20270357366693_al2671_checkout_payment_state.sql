-- AL-2671. Read collection for the checkout's original payment.
-- p_account_organization limits signed-in reads to the donor address's organization and is null on the shared address.
-- Recovery. A second run fails at CREATE FUNCTION because the signature exists.
-- Check SELECT to_regprocedure('public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text)');
-- a non-null signature means the transaction committed.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION public.checkout_payment_state(
  p_host text, p_key text, p_intake_id uuid, p_user_id uuid, p_monthly boolean,
  p_fund_id uuid, p_missionary_id uuid, p_account_organization uuid,
  p_payment_intent text
) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
  v_site uuid;
  v_surface text;
  v_prefix text;
  v_digest text;
  v_state text;
BEGIN
  IF (p_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
      AND num_nonnulls(p_intake_id, p_payment_intent) = 1
      AND (p_payment_intent IS NULL OR p_payment_intent ~ '^pi_[A-Za-z0-9]+$')
      AND p_monthly IS NOT NULL
      AND num_nonnulls(p_fund_id, p_missionary_id) = 1) IS NOT TRUE THEN
    RETURN 'pending';
  END IF;

  IF p_user_id IS NULL THEN
    SELECT h.tenant_id, h.site_id INTO v_tenant, v_site
      FROM public.resolve_verified_host(p_host) h
      JOIN public.sites s ON s.tenant_id = h.tenant_id AND s.id = h.site_id
     WHERE h.state = 'active' AND 'website' = ANY(h.surfaces) AND s.status = 'active';
    v_surface := 'website';
    v_prefix := '';
  ELSE
    IF p_fund_id IS NOT NULL THEN
      SELECT tenant_id INTO v_tenant FROM public.funds WHERE id = p_fund_id;
    ELSE
      SELECT tenant_id INTO v_tenant FROM public.missionaries WHERE id = p_missionary_id;
    END IF;
    IF p_account_organization IS NOT NULL AND p_account_organization IS DISTINCT FROM v_tenant THEN
      RETURN 'pending';
    END IF;
    IF NOT EXISTS (
      SELECT FROM authz.memberships m WHERE m.tenant_id = v_tenant AND m.user_id = p_user_id
        AND m.role = 'donor' AND m.is_active AND m.revoked_at IS NULL
    ) THEN
      RETURN 'pending';
    END IF;
    v_surface := 'donor_account';
    v_prefix := 'login:' || p_user_id::text || ':';
  END IF;

  IF v_tenant IS NULL THEN
    RETURN 'pending';
  END IF;

  IF p_monthly THEN
    v_digest := encode(sha256(convert_to(v_prefix || p_key, 'UTF8')), 'hex');
    SELECT 'paid' INTO v_state
      FROM public.recurring_groups g
      JOIN public.recurring_lines r ON r.tenant_id = g.tenant_id AND r.group_id = g.id AND r.line_num = 1
      JOIN public.recurring_cohorts c ON c.tenant_id = g.tenant_id AND c.group_id = g.id
      JOIN public.recurring_execution_legs l ON l.tenant_id = g.tenant_id AND l.cohort_id = c.id
        AND l.leg_index = 1 AND l.binding_epoch = 1
      JOIN public.recurring_provider_ops op ON op.tenant_id = g.tenant_id AND op.cohort_id = c.id
        AND op.cohort_seq = 1 AND op.request_kind = 'create_subscription'
      JOIN public.recurring_invoices i ON i.tenant_id = g.tenant_id AND i.group_id = g.id AND i.leg_id = l.id
        AND i.provider_account_id = g.provider_account_id AND i.livemode = g.livemode
        AND i.invoice_id = op.res_payload->>'latest_invoice_id'
      JOIN public.recurring_invoice_effects fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
        AND (fx.provider_account_id,fx.livemode,fx.invoice_id) = (i.provider_account_id,i.livemode,i.invoice_id)
        AND fx.effect_kind = 'paid' AND fx.amount_cents = i.paid_cents
     WHERE g.tenant_id = v_tenant AND g.key_digest = v_digest
       AND (g.id = p_intake_id OR i.pi_id = p_payment_intent)
       AND g.surface = v_surface AND (p_user_id IS NOT NULL OR g.site_id = v_site)
       AND (r.fund_id = p_fund_id OR r.missionary_id = p_missionary_id)
       AND i.due_cents > 0 AND i.paid_cents > 0 AND i.pi_id IS NOT NULL;
  ELSE
    v_digest := encode(sha256(convert_to(
      (CASE WHEN p_user_id IS NULL THEN 'guest:' ELSE v_prefix END)
      || encode(sha256(convert_to(p_key, 'UTF8')), 'hex'), 'UTF8')), 'hex');
    SELECT CASE
      WHEN d.status = 'completed' OR EXISTS (
        SELECT FROM public.payment_observations p WHERE p.tenant_id = d.tenant_id
          AND p.donation_id = d.id AND p.effect_kind = 'succeeded'
      ) OR EXISTS (
        SELECT FROM public.payment_event_cases e WHERE e.tenant_id = d.tenant_id
          AND e.donation_id = d.id AND e.kind IN ('paid_after_abandon','paid_while_parked')
      ) THEN 'paid'
      WHEN EXISTS (
        SELECT FROM public.payment_observations p WHERE p.tenant_id = d.tenant_id
          AND p.donation_id = d.id AND p.effect_kind = 'canceled'
      ) OR EXISTS (
        SELECT FROM public.donation_saga_outbox o WHERE o.tenant_id = d.tenant_id
          AND o.donation_id = d.id AND o.request_kind = 'cancel_payment' AND o.status = 'linked'
      ) THEN 'canceled'
    END INTO v_state
      FROM public.donations d
      JOIN public.donation_intake_requests r ON r.tenant_id = d.tenant_id AND r.donation_id = d.id
      JOIN public.donation_intake_lines l ON l.tenant_id = d.tenant_id AND l.donation_id = d.id AND l.line_number = 1
     WHERE d.tenant_id = v_tenant AND r.key_digest = v_digest
       AND (d.id = p_intake_id OR d.stripe_payment_intent_id = p_payment_intent)
       AND d.entry_surface = v_surface AND (p_user_id IS NOT NULL OR d.site_id = v_site)
       AND (l.fund_id = p_fund_id OR l.missionary_id = p_missionary_id);
  END IF;
  RETURN coalesce(v_state, 'pending');
END;
$$;

ALTER FUNCTION public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkout_payment_state(text,text,uuid,uuid,boolean,uuid,uuid,uuid,text) TO service_role;
COMMIT;
