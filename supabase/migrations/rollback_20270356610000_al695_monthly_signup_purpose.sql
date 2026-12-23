-- Rollback of 20270356610000_al695_monthly_signup_purpose.sql (AL-695).
-- Run it before rollback_20270313060000_al695_gift_line_purpose.sql: that file
-- drops the helpers that the functions removed here call.
-- private.recurring_gift() returns to the definition in force before. The four
-- triggers and the five functions are dropped, so a monthly gift says
-- not_recorded again, and a sign-up, a change of amount or a fund correction
-- written meanwhile has no purpose_snapshot and stays NULL. No function of
-- 20270313060000 was replaced, so they stay as they are.
-- Sealed and posted rows are never changed, so both columns, their values,
-- their checks and the field_policies rows stay. So does the narrower SELECT
-- of tenant_guard on recurring_line_terms: a table-wide SELECT would open the
-- saved names. The forward file then cannot be applied again as it stands.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.recurring_gift(
  p_tenant uuid, p_group uuid, p_lines jsonb, p_amount bigint, p_currency text,
  p_pi text, p_donor uuid, p_event_name text, p_holds jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g record;
  v_donation uuid := pg_catalog.gen_random_uuid();
  v_gift uuid;
  v_holds jsonb := COALESCE(p_holds, '[]'::jsonb);
  v_restricted uuid[];
  v_threshold bigint;
  v_large text;
  v_count bigint;
  v_held boolean;
BEGIN
  SELECT x.legal_entity_id, x.binding_id, x.provider_account_id, x.livemode, x.is_anonymous,
         x.site_id, x.surface, x.source_code_id, x.unlisted_code
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_group;

  INSERT INTO public.donations
    (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
     amount, currency, is_anonymous, site_id, entry_surface, source_code_id, unlisted_source_code,
     payment_method, is_recurring)
  VALUES
    (v_donation, p_tenant, g.legal_entity_id, g.binding_id, g.provider_account_id, g.livemode,
     p_amount, p_currency, g.is_anonymous, g.site_id,
     CASE WHEN g.surface = 'website' AND g.site_id IS NULL THEN NULL ELSE g.surface END,
     g.source_code_id, CASE WHEN g.source_code_id IS NULL THEN g.unlisted_code END,
     'card', true);

  INSERT INTO public.donation_intake_lines
    (tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
  SELECT p_tenant, v_donation, g.legal_entity_id, l.ord::integer,
         (l.value ->> 'fund_id')::uuid, (l.value ->> 'missionary_id')::uuid,
         COALESCE((l.value ->> 'is_fee_cover')::boolean, false), (l.value ->> 'amount')::bigint
    FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ord)
   ORDER BY l.ord;

  UPDATE public.donations AS d
     SET status = 'completed',
         donor_id = p_donor,
         stripe_payment_intent_id = p_pi,
         updated_at = pg_catalog.clock_timestamp()
   WHERE d.tenant_id = p_tenant
     AND d.id = v_donation;

  PERFORM p.id
     FROM public.parties AS p
    WHERE p.tenant_id = p_tenant
      AND p.id IN (
        SELECT m.party_id
          FROM public.donation_intake_lines AS l
          JOIN public.missionaries AS m
            ON m.tenant_id = l.tenant_id
           AND m.id = private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id)
         WHERE l.tenant_id = p_tenant
           AND l.donation_id = v_donation)
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::uuid[])
    INTO v_restricted
    FROM (
      SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
        FROM public.donation_intake_lines AS l
       WHERE l.tenant_id = p_tenant
         AND l.donation_id = v_donation
    ) AS w
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = p_tenant
     AND m.id = w.missionary_id
    LEFT JOIN public.parties AS p
      ON p.tenant_id = m.tenant_id
     AND p.id = m.party_id
   WHERE w.missionary_id IS NOT NULL
     AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

  IF pg_catalog.cardinality(v_restricted) > 0 THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'restricted_worker',
      'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
  END IF;

  SELECT cp.large_gift_threshold_cents
    INTO v_threshold
    FROM public.contribution_approval_policies AS cp
   WHERE cp.tenant_id = p_tenant;
  v_large := private.money_large_gift_hold(p_amount, p_currency, v_threshold);
  IF v_large IS NOT NULL THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', v_large,
      'details', pg_catalog.jsonb_build_object(
        'amount', p_amount,
        'currency', p_currency,
        'threshold_cents', v_threshold)));
  END IF;

  v_held := p_donor IS NULL OR pg_catalog.jsonb_path_exists(
    v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');

  SELECT pg_catalog.count(*)
    INTO v_count
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = p_tenant
     AND l.donation_id = v_donation;

  INSERT INTO public.staged_gifts
    (tenant_id, donation_id, legal_entity_id, donor_id, amount, currency, status, donor_match_status,
     allocation_status, review_reason, stripe_payment_intent_id, stripe_event_id)
  VALUES
    (p_tenant, v_donation, g.legal_entity_id, p_donor, p_amount, p_currency, 'needs_review',
     CASE WHEN v_held THEN 'needs_review' ELSE 'matched' END,
     CASE WHEN v_count > 1 THEN 'split' ELSE 'single_allocation' END,
     CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
     p_pi, p_event_name)
  RETURNING id INTO v_gift;

  INSERT INTO public.staged_gift_allocations
    (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
  SELECT l.tenant_id, v_gift, l.legal_entity_id, l.line_number, l.fund_id, l.missionary_id, l.is_fee_cover, l.amount
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = p_tenant
     AND l.donation_id = v_donation
   ORDER BY l.line_number;

  INSERT INTO public.staged_gift_holds
    (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
  SELECT p_tenant, v_gift, v_donation, g.legal_entity_id, h.value ->> 'reason', h.value -> 'details'
    FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

  RETURN pg_catalog.jsonb_build_object('donation_id', v_donation, 'staged_gift_id', v_gift);
END;
$$;

DROP TRIGGER donation_intake_lines_signup_terms ON public.donation_intake_lines;
DROP TRIGGER posted_gift_lines_signup_terms ON public.posted_gift_lines;
DROP TRIGGER posted_gift_successors_purpose ON public.posted_gift_successors;
DROP TRIGGER recurring_line_terms_purpose ON public.recurring_line_terms;
DROP FUNCTION private.purpose_posted_gift_successor();
DROP FUNCTION private.signup_terms_of_posted_line();
DROP FUNCTION private.signup_terms_of_intake_line();
DROP FUNCTION private.monthly_signup_terms(UUID, UUID, INTEGER, UUID, UUID, BOOLEAN, BIGINT);
DROP FUNCTION private.purpose_recurring_line_term();

COMMENT ON COLUMN public.donation_intake_lines.purpose_snapshot IS
  'What the gift was for at giving, filled by the table itself; NULL on lines from before AL-695, which are never filled in later. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. donor_terms never says that a donor accepted terms: not_captured, or not_applicable on the fee line. A worker is saved by ID only: missionary_display_name is always null here. Evidence digest: lowercase hex SHA-256 of the UTF-8 bytes of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text. Only postgres reads it.';
COMMENT ON COLUMN public.posted_gift_lines.purpose_snapshot IS
  'What the gift was for, filled by the table itself at posting; NULL on lines from before AL-695, which are never filled in later. A fund keeps the donor''s version from the intake line; a worker''s name is asked at posting. allocation.state chosen_by_staff means that staff chose the fund or worker of a payment that had no checkout. organization_fund_class is the organization''s own class of its fund, not the donor''s restriction. Evidence digest, as lowercase hex SHA-256 of UTF-8 bytes: of ((purpose_snapshot->''identity'') - ''missionary_display_name'')::text; when allocation.state is changed_in_review, of the text of allocation.donor_lines as a jsonb array, each element without missionary_display_name; for an import, the row_hash of the import row, NULL when that row was not found. Only postgres reads it: a worker may since have been restricted.';

NOTIFY pgrst, 'reload schema';
COMMIT;
