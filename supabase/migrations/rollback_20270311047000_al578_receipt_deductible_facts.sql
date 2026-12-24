-- Rollback of 20270311047000_al578_receipt_deductible_facts.sql (AL-578).
-- The four replaced functions get their earlier text back and the three helpers
-- are dropped. Issued receipt versions never change, so the deductibility key
-- stays in them; the earlier functions carry it forward and do not read it.
-- SELECT (lines_snapshot) stays with the server: those versions still hold
-- staff's answers, and no session client reads the column. For the same reason
-- the global field policy rows of lines_snapshot stay tight: visible and not
-- exportable for Mission Control, neither for export.
--
-- The earlier private.current_receipt_source() can call three kinds of receipt
-- inconsistent, which holds them back: a split gift with answers after a refund
-- or a correction; a gift whose receipt took another answer when its fund was
-- corrected, from the new fund or from the line itself; and a gift with one line
-- whose receipt stated 0 deductible and whose amount was then corrected upward.
--
-- A version written while the migration is rolled back is worked out by the old
-- rule. For the three kinds of gift above its deductible amount can be wrong, and
-- the old check can release it. After the migration is applied again, a gift that
-- was moved to another fund meanwhile keeps the first fund's answer, and the other
-- two kinds stay held back. Check by hand the gifts of these kinds that changed
-- while it was rolled back.
--
-- Line amounts: such a version carries each line's kept answer forward, but the
-- amounts inside that answer (deductible_amount, goods_services_fmv) stay those
-- of the version before it. Work a line out from its answer and its
-- amount_cents, never from them.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.gift_deductibility_inputs(p_tenant_id UUID, p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  SELECT pg_catalog.jsonb_build_object(
           'currency', le.currency,
           'legal_entity_default', le.deductibility_policy,
           'tenant_default', private.tenant_deductibility_default(v_ctx.tenant_id),
           'lines', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'line_id', l.id,
               'line_number', l.line_number,
               'amount', l.amount,
               'is_fee_cover', l.is_fee_cover,
               'designation_name', COALESCE(
                 f.name, private.worker_public_name_in_tenant(v_ctx.tenant_id, l.missionary_id)),
               'override', private.deductibility_answer(
                 l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description),
               'fund', CASE WHEN f.id IS NOT NULL THEN
                 pg_catalog.jsonb_build_object(
                   'id', f.id,
                   'answer', private.deductibility_answer(
                     f.deductibility_policy, f.goods_services_fmv, f.quid_pro_quo, f.in_kind_description)
                 )
               END
             )
             ORDER BY l.line_number
           )
         )
    INTO v_result
    FROM public.donation_intake_lines AS l
    JOIN public.legal_entities AS le
      ON le.tenant_id = l.tenant_id
     AND le.id = l.legal_entity_id
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id
     AND f.id = l.fund_id
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.donation_id = p_donation_id
   GROUP BY le.id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'gift_lines_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_result;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.current_receipt_source(p_tenant uuid, p_gift uuid)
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

  -- A label change or correction cannot bridge a void. Check the immediate
  -- successor of every earlier void, even when the current head is also void.
  IF EXISTS (
    SELECT 1 FROM public.gift_receipt_facts v
    LEFT JOIN public.gift_receipt_facts n
      ON (n.tenant_id,n.posted_gift_id,n.facts_version) = (v.tenant_id,v.posted_gift_id,v.facts_version+1)
    WHERE (v.tenant_id,v.posted_gift_id) = (p_tenant,p_gift)
      AND v.fact_reason = 'void'
      AND v.facts_version < head.facts_version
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

  IF state.is_void THEN
    decision := 'withdrawn';
    RETURN NEXT; RETURN;
  END IF;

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

CREATE OR REPLACE FUNCTION private.serialize_receipt_fact_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  prior public.gift_receipt_facts%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.posted_gift_id::text, 2681));
  SELECT f.* INTO prior FROM public.gift_receipt_facts f
   WHERE f.tenant_id=NEW.tenant_id AND f.posted_gift_id=NEW.posted_gift_id
   ORDER BY f.facts_version DESC LIMIT 1;
  IF NEW.fact_reason='void' AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) AS line
     WHERE (line->'amount_cents') IS DISTINCT FROM '0'::jsonb
  ) THEN
    RAISE EXCEPTION 'Every void receipt line must have a zero amount.' USING ERRCODE='23514';
  END IF;
  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN
    RETURN NEW; -- Existing initial inserts retain their unique/ON CONFLICT behavior.
  END IF;
  IF NEW.facts_version <> COALESCE(prior.facts_version,0)+1 THEN
    RAISE EXCEPTION 'Receipt version changed.' USING ERRCODE='40001';
  END IF;
  IF (prior.fact_reason='void' AND NOT (NEW.fact_reason='dispute' AND EXISTS (
    SELECT 1 FROM public.gift_disputes c JOIN public.posted_gifts g ON g.tenant_id=c.tenant_id AND g.donation_id=c.donation_id
      JOIN public.posted_gift_entries e ON e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
     WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.posted_gift_id AND c.status='won'
       AND c.loss_posted AND c.reinstates_void_id=prior.id AND c.reinstatement_fact_id=NEW.id
       AND e.entry_kind='dispute_reinstatement' AND e.source_key=c.dispute_id||'/'||e.posted_gift_line_id::text))
    AND NOT (NEW.fact_reason='refund' AND EXISTS (
    SELECT 1 FROM private.gift_refunds r JOIN public.posted_gifts g
     ON g.tenant_id=r.tenant_id AND g.donation_id=r.donation_id WHERE g.tenant_id=NEW.tenant_id
      AND g.id=NEW.posted_gift_id AND r.state='failed' AND r.posted
      AND r.reinstates_void_id=prior.id AND r.reinstatement_fact_id=NEW.id
      AND EXISTS (SELECT 1 FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
       AND e.entry_kind='refund_reinstatement' AND e.source_key=r.refund_id||'/'||e.posted_gift_line_id::text)))) OR (NEW.fact_reason='void' AND NEW.total_amount_cents<>0) THEN
    RAISE EXCEPTION 'Invalid void receipt revision.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason='worker_restricted' AND (
      prior.id IS NULL OR (NEW.donor_id,NEW.total_amount_cents,NEW.tax_deductible_amount_cents) IS DISTINCT FROM
        (prior.donor_id,prior.total_amount_cents,prior.tax_deductible_amount_cents)
      OR (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY a(l,n))
          IS DISTINCT FROM (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY a(l,n))
  ) THEN
    RAISE EXCEPTION 'A restricted reissue preserves the gift and its money.' USING ERRCODE='23514';
  END IF;
  IF prior.id IS NOT NULL AND (NEW.receipt_number<>prior.receipt_number OR NEW.fact_reason='initial') THEN
    RAISE EXCEPTION 'Invalid successor receipt.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION private.receipt_fact_lines(p_tenant_id uuid, p_staged_gift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_alloc RECORD;
  v_worker UUID;
  v_fund_kind TEXT;
  v_fund_restriction_class TEXT;
  v_line JSONB;
  v_lines JSONB := '[]'::JSONB;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  FOR v_alloc IN
    SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount,
           l.id IS NOT NULL AS is_posted, l.posted_name
      FROM public.staged_gift_allocations AS a
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = a.tenant_id
       AND g.staged_gift_id = a.staged_gift_id
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id
       AND l.posted_gift_id = g.id
       AND l.line_number = a.line_number
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number
  LOOP
    v_worker := private.line_worker_id(p_tenant_id, v_alloc.missionary_id, v_alloc.fund_id);
    v_fund_kind := NULL;
    v_fund_restriction_class := NULL;
    IF v_alloc.fund_id IS NOT NULL THEN
      SELECT f.fund_kind, f.restriction_class
        INTO v_fund_kind, v_fund_restriction_class
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = v_alloc.fund_id;
    END IF;

    v_line := pg_catalog.jsonb_build_object(
      'line_number', v_alloc.line_number,
      'amount_cents', v_alloc.amount,
      'is_fee_cover', v_alloc.is_fee_cover,
      'fund_id', v_alloc.fund_id,
      'missionary_id', v_worker,
      'label', CASE
                 WHEN v_alloc.is_posted THEN v_alloc.posted_name
                 ELSE private.posted_line_name(p_tenant_id, v_alloc.fund_id, v_alloc.missionary_id)
               END
    );
    IF v_alloc.fund_id IS NOT NULL
       AND NOT v_alloc.is_fee_cover
       AND v_fund_kind = 'organization' THEN
      v_line := v_line || pg_catalog.jsonb_build_object(
        'restriction_class', v_fund_restriction_class
      );
    END IF;

    v_lines := v_lines || pg_catalog.jsonb_build_array(v_line);
  END LOOP;

  RETURN v_lines;
END;
$function$;

DROP FUNCTION private.receipt_deductibility(JSONB, BIGINT);
DROP FUNCTION private.gift_line_answers(UUID, UUID, UUID);
DROP FUNCTION private.deductibility_in_force(UUID, UUID, UUID);

NOTIFY pgrst, 'reload schema';
COMMIT;
