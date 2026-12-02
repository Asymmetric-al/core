-- Local, seeded-database proof for donation fee replay. All writes roll back.
-- AL-2681 WP8b (20261201030000) drops the legacy saga's functions, so the
-- proof checks they are gone and that a stored legacy row keeps its fee quote:
-- the initial write is allowed before processing, a quote is never replaced,
-- and nothing changes once processing has begun or the row is completed.
\set ON_ERROR_STOP on

BEGIN;

DO $proof$
DECLARE
  v_tenant_id UUID;
  v_donor_id UUID;
  v_donation_id UUID;
  v_outbox_id UUID;
  v_case TEXT;
  v_rejected BOOLEAN;
  v_signature TEXT;
  v_quote CONSTANT JSONB := '{"gift_amount_cents":"10000","cover_fees":"false","payment_method":"card","cover_amount_cents":"0","estimated_fee_cents":"320"}';
  v_other_quote CONSTANT JSONB := '{"gift_amount_cents":"10000","cover_fees":"false","payment_method":"ach","cover_amount_cents":"0","estimated_fee_cents":"80"}';
BEGIN
  FOREACH v_signature IN ARRAY ARRAY[
    'public.begin_donation_saga(uuid,uuid,uuid,bigint,text,uuid,uuid,text,text,text,jsonb)',
    'public.atomic_create_donation_with_audit(uuid,uuid,uuid,uuid,bigint,text,uuid,text,text,jsonb,text,text)',
    'public.claim_donation_saga_event(uuid,uuid)',
    'public.claim_due_donation_saga_events(uuid,integer,uuid)',
    'public.claim_donation_saga_event_with_fee_quote(uuid,uuid,jsonb)',
    'public.complete_donation_saga_event(uuid,uuid,text,text,jsonb)',
    'public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer)',
    'public.record_donation_saga_failure(uuid,uuid,text,text,integer,integer,uuid)'
  ] LOOP
    IF pg_catalog.to_regprocedure(v_signature) IS NOT NULL THEN
      RAISE EXCEPTION 'The legacy saga function % must be dropped', v_signature;
    END IF;
  END LOOP;

  SELECT tenant_id INTO v_tenant_id
  FROM public.profiles WHERE tenant_id IS NOT NULL ORDER BY id LIMIT 1;
  IF v_tenant_id IS NULL THEN
    RAISE EXCEPTION 'Run the repository seed before this proof';
  END IF;

  FOREACH v_case IN ARRAY ARRAY['quoted', 'legacy', 'hydrated'] LOOP
    INSERT INTO public.donors (tenant_id, party_id, giving_preferences, total_given)
    VALUES (v_tenant_id, public.donor_party_for_insert(v_tenant_id, NULL, NULL, NULL), '{}'::jsonb, 0)
    RETURNING id INTO v_donor_id;
    INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status)
    VALUES (v_tenant_id, v_donor_id, 10000, 'usd', 'processing')
    RETURNING id INTO v_donation_id;
    INSERT INTO public.donation_saga_outbox
      (tenant_id, donation_id, donor_id, amount, currency, idempotency_key, status, next_attempt_at, fee_extras)
    VALUES (v_tenant_id, v_donation_id, v_donor_id, 10000, 'usd', 'fee-replay-proof-' || v_case, 'pending', now(),
            CASE WHEN v_case = 'quoted'
              THEN v_quote || '{"unrelated_key":"ignored by fee comparison"}'::jsonb
              ELSE '{}'::jsonb END)
    RETURNING id INTO v_outbox_id;

    IF v_case = 'hydrated' THEN
      UPDATE public.donation_saga_outbox SET fee_extras = v_quote WHERE id = v_outbox_id;
    END IF;

    IF v_case <> 'legacy' THEN
      UPDATE public.donation_saga_outbox SET fee_extras = v_quote WHERE id = v_outbox_id;
      v_rejected := FALSE;
      BEGIN
        UPDATE public.donation_saga_outbox SET fee_extras = v_other_quote WHERE id = v_outbox_id;
      EXCEPTION WHEN check_violation THEN v_rejected := TRUE;
      END;
      IF NOT v_rejected THEN RAISE EXCEPTION 'An existing quote must be immutable before processing'; END IF;
    END IF;

    UPDATE public.donation_saga_outbox SET status = 'processing', attempt_count = 1 WHERE id = v_outbox_id;
    UPDATE public.donation_saga_outbox SET fee_extras = fee_extras WHERE id = v_outbox_id;
    v_rejected := FALSE;
    BEGIN
      UPDATE public.donation_saga_outbox SET fee_extras = v_other_quote WHERE id = v_outbox_id;
    EXCEPTION WHEN check_violation THEN v_rejected := TRUE;
    END;
    IF NOT v_rejected THEN RAISE EXCEPTION 'A row in processing must reject changed fee extras'; END IF;

    UPDATE public.donation_saga_outbox SET status = 'completed' WHERE id = v_outbox_id;
    IF v_case = 'legacy' AND EXISTS (
      SELECT 1 FROM public.donation_saga_outbox
      WHERE id = v_outbox_id AND fee_extras <> '{}'::jsonb
    ) THEN RAISE EXCEPTION 'A legacy row must keep its absent fee extras'; END IF;
    v_rejected := FALSE;
    BEGIN
      UPDATE public.donation_saga_outbox SET fee_extras = v_other_quote WHERE id = v_outbox_id;
    EXCEPTION WHEN check_violation THEN v_rejected := TRUE;
    END;
    IF NOT v_rejected THEN RAISE EXCEPTION 'Completed events must preserve provider fee parameters'; END IF;
  END LOOP;
END;
$proof$;

ROLLBACK;
