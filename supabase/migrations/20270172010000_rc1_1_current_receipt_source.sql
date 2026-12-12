-- AL-2681 RC1-1. Source facts only. No file, recipient or delivery authority.
-- Down, before any consumer depends on this read:
-- DROP FUNCTION private.current_receipt_source(uuid,uuid);
-- DROP TYPE private.receipt_source_decision;
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TYPE private.receipt_source_decision AS ENUM (
  'current', 'out_of_scope', 'issuer_not_supported', 'issuer_tax_id_missing',
  'donor_legal_name_missing', 'withdrawn', 'missing_facts', 'inconsistent',
  'pending_reissue', 'unsafe_projection'
);
REVOKE ALL ON TYPE private.receipt_source_decision FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.current_receipt_source(p_tenant uuid, p_gift uuid)
RETURNS TABLE(decision private.receipt_source_decision, facts_id uuid, facts_version integer)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  gift public.posted_gifts%ROWTYPE;
  head public.gift_receipt_facts%ROWTYPE;
  initial public.gift_receipt_facts%ROWTYPE;
  state private.posted_gift_revision_state%ROWTYPE;
  intake record;
  balance numeric;
  refunded numeric;
  disputed numeric;
  reconciled boolean;
BEGIN
  SELECT g.* INTO gift FROM public.posted_gifts g
   WHERE (g.tenant_id,g.id) = (p_tenant,p_gift);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE = 'P0002';
  END IF;

  -- No filtering by amount, reason, label, recipient or artifact before choosing the head.
  SELECT f.* INTO head FROM public.gift_receipt_facts f
   WHERE (f.tenant_id,f.posted_gift_id) = (p_tenant,p_gift)
   ORDER BY f.facts_version DESC LIMIT 1;

  IF gift.posting_kind <> 'online_intake' OR gift.recorded_outside_asym
     OR gift.import_batch_id IS NOT NULL OR gift.receipt_eligibility = 'recorded_outside_asym' THEN
    decision := 'out_of_scope';
  ELSIF gift.receipt_eligibility IS DISTINCT FROM 'eligible' THEN
    decision := gift.receipt_ineligibility_reason::private.receipt_source_decision;
  ELSIF head.id IS NULL THEN
    decision := 'missing_facts';
  END IF;
  IF decision IS NOT NULL THEN RETURN NEXT; RETURN; END IF;

  decision := 'inconsistent';
  SELECT d.status, d.provider_account_ref, d.livemode, COALESCE(d.refund_amount,0) AS refund_amount,
         s.status AS stage_status
    INTO intake
    FROM public.donations d JOIN public.staged_gifts s
      ON (s.tenant_id,s.donation_id) = (d.tenant_id,d.id)
   WHERE (d.tenant_id,d.id,s.id) = (p_tenant,gift.donation_id,gift.staged_gift_id)
     AND d.intake_format = 'line_based' AND s.intake_format = 'line_based'
     AND (d.legal_entity_id,d.payment_account_binding_id,d.amount,d.currency) =
         (gift.legal_entity_id,gift.payment_account_binding_id,gift.amount,gift.currency)
     AND (s.legal_entity_id,s.donor_id,s.amount,s.currency) =
         (gift.legal_entity_id,gift.donor_id,gift.amount,gift.currency);
  IF NOT FOUND THEN RETURN NEXT; RETURN; END IF;

  SELECT r.* INTO state FROM private.posted_gift_revision_state r
   WHERE (r.tenant_id,r.posted_gift_id) = (p_tenant,p_gift);
  SELECT f.* INTO initial FROM public.gift_receipt_facts f
   WHERE (f.tenant_id,f.posted_gift_id,f.facts_version) = (p_tenant,p_gift,1);
  IF NOT FOUND OR initial.fact_reason <> 'initial' OR state.current_facts_id IS DISTINCT FROM head.id
     OR (initial.legal_entity_id,initial.donor_id,initial.currency,initial.gift_date) IS DISTINCT FROM
        (gift.legal_entity_id,gift.donor_id,gift.currency,gift.gift_date)
  THEN RETURN NEXT; RETURN; END IF;

  -- Check every link, including an intervening version later corrected back.
  -- Financial effects use the initial nondeductible basis. Staff corrections
  -- use the prior basis and restricted reissues can change only labels.
  IF EXISTS (
    SELECT 1 FROM public.gift_receipt_facts f
    LEFT JOIN public.gift_receipt_facts prior
      ON (prior.tenant_id,prior.posted_gift_id,prior.facts_version) =
         (f.tenant_id,f.posted_gift_id,f.facts_version-1)
    WHERE (f.tenant_id,f.posted_gift_id) = (p_tenant,p_gift) AND f.facts_version > 1
      AND (prior.id IS NULL OR f.fact_reason = 'initial'
        OR (f.fact_reason = 'void') <> (f.total_amount_cents = 0)
        OR (f.legal_entity_id,f.donor_id,f.currency,f.gift_date,f.receipt_number,
            f.issuer_legal_name,f.issuer_country_code,f.issuer_tax_id,f.donor_legal_name,f.donor_address)
           IS DISTINCT FROM
           (prior.legal_entity_id,prior.donor_id,prior.currency,prior.gift_date,prior.receipt_number,
            prior.issuer_legal_name,prior.issuer_country_code,prior.issuer_tax_id,prior.donor_legal_name,prior.donor_address)
        OR f.tax_deductible_amount_cents <> greatest(0,f.total_amount_cents -
           CASE WHEN f.fact_reason IN ('correction','worker_restricted')
                THEN prior.total_amount_cents - prior.tax_deductible_amount_cents
                ELSE initial.total_amount_cents - initial.tax_deductible_amount_cents END)
        OR (f.fact_reason = 'worker_restricted' AND (
           f.total_amount_cents <> prior.total_amount_cents OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(f.lines_snapshot) WITH ORDINALITY a(line,n)
             FULL JOIN jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY b(line,n) USING (n)
             WHERE CASE WHEN jsonb_typeof(a.line) = 'object' AND jsonb_typeof(b.line) = 'object'
                        THEN a.line - 'label' <> b.line - 'label' ELSE true END
           )
        )))
  ) THEN RETURN NEXT; RETURN; END IF;

  -- Corrections affect the ledger, never the captured cash. Only booked
  -- reversals and their signed inverses consume or restore that cash.
  SELECT gift.amount + COALESCE(sum(e.amount_delta_cents),0),
         -COALESCE(sum(e.amount_delta_cents) FILTER (
           WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement')),0),
         -COALESCE(sum(e.amount_delta_cents) FILTER (
           WHERE e.entry_kind IN ('dispute_reversal','dispute_reinstatement')),0)
    INTO balance, refunded, disputed
    FROM public.posted_gift_entries e
   WHERE (e.tenant_id,e.posted_gift_id) = (p_tenant,p_gift);
  IF balance <> head.total_amount_cents OR refunded <> intake.refund_amount
     OR state.is_void IS DISTINCT FROM (balance = 0)
     OR (head.fact_reason = 'void') IS DISTINCT FROM (balance = 0)
     OR intake.status IS DISTINCT FROM 'completed' OR intake.stage_status IS DISTINCT FROM 'posted'
     OR (balance > 0 AND (refunded + disputed >= gift.amount OR (
       SELECT a.effective_values->>'paymentStatus' FROM public.contribution_adjustments a
        WHERE (a.tenant_id,a.donation_id) = (p_tenant,gift.donation_id)
          AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
        ORDER BY a.created_at DESC,a.id DESC LIMIT 1
     ) = 'refunded'))
  THEN RETURN NEXT; RETURN; END IF;

  -- Match each ordered allocation, including the fee, to the current target and
  -- balance. Compare JSON values directly so damaged snapshots cannot fail a cast.
  SELECT count(*) = jsonb_array_length(head.lines_snapshot)
     AND sum(l.amount) = gift.amount
     AND COALESCE(sum(l.amount) FILTER (WHERE l.is_fee_cover),0) = gift.fee_cover_amount_cents
     AND sum(b.cents) = balance
     AND bool_and((x.line @> jsonb_build_object('line_number',l.line_number,
            'amount_cents',b.cents,'is_fee_cover',l.is_fee_cover,'fund_id',l.fund_id)
          AND (x.line->>'missionary_id' IS NOT DISTINCT FROM l.missionary_id::text
               OR (x.line->>'missionary_id' IS NULL AND l.fund_id IS NOT NULL))
          AND (jsonb_typeof(x.line->'label') = 'string'
               OR (l.missionary_id IS NOT NULL AND x.line->'label' = 'null'::jsonb))) IS TRUE)
    INTO reconciled
    FROM private.posted_refundable_balances(p_tenant,p_gift) b
    JOIN (
      SELECT t.*, (row_number() OVER (ORDER BY t.line_number) - 1)::integer AS snapshot_index
        FROM private.posted_gift_line_targets t
       WHERE (t.tenant_id,t.posted_gift_id) = (p_tenant,p_gift)
    ) l
      ON (l.tenant_id,l.posted_gift_id,l.id) = (b.tenant_id,b.posted_gift_id,b.posted_gift_line_id)
    CROSS JOIN LATERAL (SELECT head.lines_snapshot->l.snapshot_index AS line) x;
  IF reconciled IS NOT TRUE THEN RETURN NEXT; RETURN; END IF;

  IF state.is_void THEN
    decision := 'withdrawn';
    RETURN NEXT; RETURN;
  END IF;

  -- A label change or correction cannot bridge a void. Check the immediate
  -- successor of each void, even when the current version came much later.
  IF EXISTS (
    SELECT 1 FROM public.gift_receipt_facts v
    LEFT JOIN public.gift_receipt_facts n
      ON (n.tenant_id,n.posted_gift_id,n.facts_version) = (v.tenant_id,v.posted_gift_id,v.facts_version+1)
    WHERE (v.tenant_id,v.posted_gift_id) = (p_tenant,p_gift) AND v.fact_reason = 'void'
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT 'dispute' AS reason, d.dispute_id AS reference, d.amount_cents AS amount
            FROM public.gift_disputes d
           WHERE (d.tenant_id,d.donation_id,d.provider_account_ref,d.livemode) =
                 (p_tenant,gift.donation_id,intake.provider_account_ref,intake.livemode)
             -- The insert guard sees loss_posted=true. The reducer clears it
             -- immediately after booking a win. The paired entries persist.
             AND d.status = 'won' AND NOT d.loss_posted
             AND (d.reinstates_void_id,d.reinstatement_fact_id) = (v.id,n.id)
          UNION ALL
          SELECT 'refund', r.refund_id, r.amount FROM private.gift_refunds r
           WHERE (r.tenant_id,r.donation_id,r.account,r.livemode) =
                 (p_tenant,gift.donation_id,intake.provider_account_ref,intake.livemode)
             AND r.state = 'failed' AND r.posted
             AND (r.reinstates_void_id,r.reinstatement_fact_id) = (v.id,n.id)
        ) proof JOIN public.posted_gift_entries e
          ON (e.tenant_id,e.posted_gift_id) = (p_tenant,p_gift)
         AND e.entry_kind = proof.reason || '_reinstatement'
         AND e.source_key = proof.reference || '/' || e.posted_gift_line_id::text
         AND e.amount_delta_cents > 0
        JOIN public.posted_gift_entries reversal
          ON (reversal.tenant_id,reversal.posted_gift_id,reversal.posted_gift_line_id,reversal.source_key) =
             (e.tenant_id,e.posted_gift_id,e.posted_gift_line_id,e.source_key)
         AND reversal.entry_kind = proof.reason || '_reversal'
         AND reversal.amount_delta_cents = -e.amount_delta_cents
        WHERE proof.reason = n.fact_reason AND proof.amount = n.total_amount_cents
        HAVING sum(e.amount_delta_cents) = n.total_amount_cents
      )
  ) THEN RETURN NEXT; RETURN; END IF;

  IF EXISTS (SELECT 1 FROM private.receipt_reissues q
              WHERE (q.tenant_id,q.posted_gift_id,q.previous_facts_id) = (p_tenant,p_gift,head.id)
                AND q.completed_at IS NULL) THEN
    decision := 'pending_reissue';
  ELSIF private.publication_safe_receipt_lines(p_tenant,head.lines_snapshot) IS DISTINCT FROM head.lines_snapshot THEN
    decision := 'unsafe_projection';
  ELSE
    decision := 'current';
    facts_id := head.id;
    facts_version := head.facts_version;
  END IF;
  RETURN NEXT;
END $$;

REVOKE ALL ON FUNCTION private.current_receipt_source(uuid,uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMIT;
