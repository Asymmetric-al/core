-- AL-2681: extract ledger-only posted-gift effect allocation and add pre-post
-- financial finalization helper without altering posting entry points or
-- historical rows. Also checks earlier void transitions before a void head in
-- private.current_receipt_source.
--
-- Locks:
--   Metadata locks only on new and replaced functions in schema private; zero
--   table DDL locks. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery probe:
--   SELECT to_regprocedure('private.book_gift_effect_entries(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)') IS NOT NULL
--      AND to_regprocedure('private.finalize_preposted_gift_effects(uuid,uuid)') IS NOT NULL AS committed;
--
-- Down begins
-- SET LOCAL lock_timeout = '5s';
-- CREATE OR REPLACE FUNCTION private.book_gift_effect(
--   p_tenant uuid,
--   p_gift uuid,
--   p_donation uuid,
--   p_source text,
--   p_amount bigint,
--   p_named jsonb,
--   p_effect text,
--   p_reinstate boolean
-- )
-- RETURNS void
-- LANGUAGE plpgsql
-- VOLATILE
-- PARALLEL UNSAFE
-- SECURITY INVOKER
-- SET search_path TO ''
-- AS $function$
-- DECLARE
--  g public.posted_gifts%ROWTYPE; prior public.gift_receipt_facts%ROWTYPE; next_lines jsonb; next_sum bigint;
--  next_fact uuid:=pg_catalog.gen_random_uuid(); kind text; source_prefix text; changes jsonb;
-- BEGIN
--  IF p_effect NOT IN ('refund','dispute') OR p_effect IS NULL THEN RAISE EXCEPTION 'Unknown financial effect' USING ERRCODE='22023'; END IF;
--  SELECT pg.* INTO STRICT g FROM public.posted_gifts pg WHERE pg.id=p_gift AND pg.tenant_id=p_tenant AND pg.donation_id=p_donation;
--  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(g.id::text,2681));
--  SELECT f.* INTO prior FROM public.gift_receipt_facts f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift ORDER BY f.facts_version DESC LIMIT 1;
--  kind:=p_effect||CASE WHEN p_reinstate THEN '_reinstatement' ELSE '_reversal' END;
--  source_prefix:=p_source||'/';
--  IF p_reinstate THEN
--    SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id,-e.amount_delta_cents) INTO changes
--    FROM public.posted_gift_entries e WHERE e.tenant_id=p_tenant AND e.posted_gift_id=p_gift
--      AND e.entry_kind=p_effect||'_reversal' AND e.source_key=source_prefix||e.posted_gift_line_id::text;
--  ELSE
--    SELECT pg_catalog.jsonb_object_agg(a.line_id,-a.cents) INTO changes
--    FROM private.refund_allocations(p_tenant,p_gift,p_amount,p_named) a;
--  END IF;
--  IF changes IS NULL THEN RAISE EXCEPTION 'Missing payment allocations' USING ERRCODE='55000'; END IF;
--  INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,source_key,amount_delta_cents)
--  SELECT p_tenant,p_gift,n.key::uuid,g.legal_entity_id,g.currency,kind,source_prefix||n.key,n.value::bigint FROM pg_catalog.jsonb_each_text(changes) n;
--  IF g.receipt_eligibility<>'eligible' THEN RETURN; END IF;
--  IF prior.id IS NULL THEN RAISE EXCEPTION 'Missing initial receipt' USING ERRCODE='55000'; END IF;
--  SELECT pg_catalog.jsonb_agg(s.item||pg_catalog.jsonb_build_object('amount_cents',s.cents) ORDER BY s.n),sum(s.cents)
--  INTO next_lines,next_sum FROM (
--    SELECT x.item,x.n,(x.item->>'amount_cents')::bigint+COALESCE((changes->>l.id::text)::bigint,0) AS cents
--    FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY x(item,n)
--    JOIN public.posted_gift_lines l ON l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.line_number=(x.item->>'line_number')::integer
--  ) s;
--  IF next_sum IS DISTINCT FROM prior.total_amount_cents+(CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
--    RAISE EXCEPTION 'Unbalanced successor receipt' USING ERRCODE='23514';
--  END IF;
--  IF p_reinstate AND prior.fact_reason='void' THEN
--    IF p_effect='refund' THEN
--      UPDATE private.gift_refunds f SET reinstates_void_id=prior.id,reinstatement_fact_id=next_fact
--       FROM public.donations d WHERE d.tenant_id=p_tenant AND d.id=p_donation AND f.tenant_id=d.tenant_id
--        AND f.donation_id=d.id AND f.account=d.provider_account_ref AND f.livemode=d.livemode AND f.refund_id=p_source;
--    ELSE
--      UPDATE public.gift_disputes c SET reinstates_void_id=prior.id,reinstatement_fact_id=next_fact
--       WHERE c.tenant_id=p_tenant AND c.donation_id=p_donation AND c.dispute_id=p_source AND c.status='won' AND c.loss_posted;
--    END IF;
--  END IF;
--  PERFORM private.append_posted_gift_successor(prior,next_fact,CASE WHEN next_sum=0 THEN 'void' ELSE p_effect END,next_sum,
--   GREATEST(0,next_sum-(SELECT initial.total_amount_cents-initial.tax_deductible_amount_cents FROM public.gift_receipt_facts initial
--     WHERE initial.tenant_id=p_tenant AND initial.posted_gift_id=p_gift AND initial.facts_version=1)),next_lines);
--  INSERT INTO private.refund_receipt_corrections(tenant_id,delivery_id,facts_id)
--  SELECT l.tenant_id,l.id,next_fact FROM public.email_send_logs l WHERE l.tenant_id=p_tenant AND l.staged_gift_id=g.staged_gift_id
--   AND l.purpose IN ('receipt','updated_receipt') AND l.status IN ('sent','submitting','unknown')
--  ORDER BY l.id FOR NO KEY UPDATE OF l NOWAIT;
--  UPDATE public.email_send_logs l
--  SET status=CASE WHEN l.status='pending' THEN 'not_sent' ELSE 'unknown' END,error_code='receipt_superseded'
--  WHERE l.tenant_id=p_tenant AND l.id IN (
--    SELECT candidate.id FROM public.email_send_logs candidate WHERE candidate.tenant_id=p_tenant
--     AND candidate.staged_gift_id=g.staged_gift_id AND candidate.purpose IN ('receipt','updated_receipt')
--     AND candidate.status IN ('pending','submitting') ORDER BY candidate.id FOR NO KEY UPDATE SKIP LOCKED);
-- END $function$;
-- CREATE OR REPLACE FUNCTION private.current_receipt_source(p_tenant uuid, p_gift uuid)
-- RETURNS TABLE(decision private.receipt_source_decision, facts_id uuid, facts_version integer)
-- LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $down_source$
-- DECLARE
--   gift public.posted_gifts%ROWTYPE;
--   head public.gift_receipt_facts%ROWTYPE;
--   initial public.gift_receipt_facts%ROWTYPE;
--   state private.posted_gift_revision_state%ROWTYPE;
--   intake record;
--   balance numeric;
--   refunded numeric;
--   disputed numeric;
--   reconciled boolean;
-- BEGIN
--   SELECT g.* INTO gift FROM public.posted_gifts g
--    WHERE (g.tenant_id,g.id) = (p_tenant,p_gift);
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE = 'P0002';
--   END IF;
--   SELECT f.* INTO head FROM public.gift_receipt_facts f
--    WHERE (f.tenant_id,f.posted_gift_id) = (p_tenant,p_gift)
--    ORDER BY f.facts_version DESC LIMIT 1;
--   IF gift.posting_kind <> 'online_intake' OR gift.recorded_outside_asym
--      OR gift.import_batch_id IS NOT NULL OR gift.receipt_eligibility = 'recorded_outside_asym' THEN
--     decision := 'out_of_scope';
--   ELSIF gift.receipt_eligibility IS DISTINCT FROM 'eligible' THEN
--     decision := gift.receipt_ineligibility_reason::private.receipt_source_decision;
--   ELSIF head.id IS NULL THEN
--     decision := 'missing_facts';
--   END IF;
--   IF decision IS NOT NULL THEN RETURN NEXT; RETURN; END IF;
--   decision := 'inconsistent';
--   SELECT d.status, d.provider_account_ref, d.livemode, COALESCE(d.refund_amount,0) AS refund_amount,
--          s.status AS stage_status
--     INTO intake
--     FROM public.donations d JOIN public.staged_gifts s
--       ON (s.tenant_id,s.donation_id) = (d.tenant_id,d.id)
--    WHERE (d.tenant_id,d.id,s.id) = (p_tenant,gift.donation_id,gift.staged_gift_id)
--      AND d.intake_format = 'line_based' AND s.intake_format = 'line_based'
--      AND (d.legal_entity_id,d.payment_account_binding_id,d.amount,d.currency) =
--          (gift.legal_entity_id,gift.payment_account_binding_id,gift.amount,gift.currency)
--      AND (s.legal_entity_id,s.donor_id,s.amount,s.currency) =
--          (gift.legal_entity_id,gift.donor_id,gift.amount,gift.currency);
--   IF NOT FOUND THEN RETURN NEXT; RETURN; END IF;
--   SELECT r.* INTO state FROM private.posted_gift_revision_state r
--    WHERE (r.tenant_id,r.posted_gift_id) = (p_tenant,p_gift);
--   SELECT f.* INTO initial FROM public.gift_receipt_facts f
--    WHERE (f.tenant_id,f.posted_gift_id,f.facts_version) = (p_tenant,p_gift,1);
--   IF NOT FOUND OR initial.fact_reason <> 'initial' OR state.current_facts_id IS DISTINCT FROM head.id
--      OR (initial.legal_entity_id,initial.donor_id,initial.currency,initial.gift_date) IS DISTINCT FROM
--         (gift.legal_entity_id,gift.donor_id,gift.currency,gift.gift_date)
--   THEN RETURN NEXT; RETURN; END IF;
--   IF EXISTS (
--     SELECT 1 FROM public.gift_receipt_facts f
--     LEFT JOIN public.gift_receipt_facts prior
--       ON (prior.tenant_id,prior.posted_gift_id,prior.facts_version) =
--          (f.tenant_id,f.posted_gift_id,f.facts_version-1)
--     WHERE (f.tenant_id,f.posted_gift_id) = (p_tenant,p_gift) AND f.facts_version > 1
--       AND (prior.id IS NULL OR f.fact_reason = 'initial'
--         OR (f.fact_reason = 'void') <> (f.total_amount_cents = 0)
--         OR (f.legal_entity_id,f.donor_id,f.currency,f.gift_date,f.receipt_number,
--             f.issuer_legal_name,f.issuer_country_code,f.issuer_tax_id,f.donor_legal_name,f.donor_address)
--            IS DISTINCT FROM
--            (prior.legal_entity_id,prior.donor_id,prior.currency,prior.gift_date,prior.receipt_number,
--             prior.issuer_legal_name,prior.issuer_country_code,prior.issuer_tax_id,prior.donor_legal_name,prior.donor_address)
--         OR f.tax_deductible_amount_cents <> greatest(0,f.total_amount_cents -
--            CASE WHEN f.fact_reason IN ('correction','worker_restricted')
--                 THEN prior.total_amount_cents - prior.tax_deductible_amount_cents
--                 ELSE initial.total_amount_cents - initial.tax_deductible_amount_cents END)
--         OR (f.fact_reason = 'worker_restricted' AND (
--            f.total_amount_cents <> prior.total_amount_cents OR EXISTS (
--              SELECT 1 FROM jsonb_array_elements(f.lines_snapshot) WITH ORDINALITY a(line,n)
--              FULL JOIN jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY b(line,n) USING (n)
--              WHERE CASE WHEN jsonb_typeof(a.line) = 'object' AND jsonb_typeof(b.line) = 'object'
--                         THEN a.line - 'label' <> b.line - 'label' ELSE true END
--            )
--         )))
--   ) THEN RETURN NEXT; RETURN; END IF;
--   SELECT gift.amount + COALESCE(sum(e.amount_delta_cents),0),
--          -COALESCE(sum(e.amount_delta_cents) FILTER (
--            WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement')),0),
--          -COALESCE(sum(e.amount_delta_cents) FILTER (
--            WHERE e.entry_kind IN ('dispute_reversal','dispute_reinstatement')),0)
--     INTO balance, refunded, disputed
--     FROM public.posted_gift_entries e
--    WHERE (e.tenant_id,e.posted_gift_id) = (p_tenant,p_gift);
--   IF balance <> head.total_amount_cents OR refunded <> intake.refund_amount
--      OR state.is_void IS DISTINCT FROM (balance = 0)
--      OR (head.fact_reason = 'void') IS DISTINCT FROM (balance = 0)
--      OR intake.status IS DISTINCT FROM 'completed' OR intake.stage_status IS DISTINCT FROM 'posted'
--      OR (balance > 0 AND (refunded + disputed >= gift.amount OR (
--        SELECT a.effective_values->>'paymentStatus' FROM public.contribution_adjustments a
--         WHERE (a.tenant_id,a.donation_id) = (p_tenant,gift.donation_id)
--           AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
--         ORDER BY a.created_at DESC,a.id DESC LIMIT 1
--      ) = 'refunded'))
--   THEN RETURN NEXT; RETURN; END IF;
--   SELECT count(*) = jsonb_array_length(head.lines_snapshot)
--      AND sum(l.amount) = gift.amount
--      AND COALESCE(sum(l.amount) FILTER (WHERE l.is_fee_cover),0) = gift.fee_cover_amount_cents
--      AND sum(b.cents) = balance
--      AND bool_and((x.line @> jsonb_build_object('line_number',l.line_number,
--             'amount_cents',b.cents,'is_fee_cover',l.is_fee_cover,'fund_id',l.fund_id)
--           AND (x.line->>'missionary_id' IS NOT DISTINCT FROM l.missionary_id::text
--                OR (x.line->>'missionary_id' IS NULL AND l.fund_id IS NOT NULL))
--           AND (jsonb_typeof(x.line->'label') = 'string'
--                OR (l.missionary_id IS NOT NULL AND x.line->'label' = 'null'::jsonb))) IS TRUE)
--     INTO reconciled
--     FROM private.posted_refundable_balances(p_tenant,p_gift) b
--     JOIN (
--       SELECT t.*, (row_number() OVER (ORDER BY t.line_number) - 1)::integer AS snapshot_index
--         FROM private.posted_gift_line_targets t
--        WHERE (t.tenant_id,t.posted_gift_id) = (p_tenant,p_gift)
--     ) l
--       ON (l.tenant_id,l.posted_gift_id,l.id) = (b.tenant_id,b.posted_gift_id,b.posted_gift_line_id)
--     CROSS JOIN LATERAL (SELECT head.lines_snapshot->l.snapshot_index AS line) x;
--   IF reconciled IS NOT TRUE THEN RETURN NEXT; RETURN; END IF;
--   IF state.is_void THEN
--     decision := 'withdrawn';
--     RETURN NEXT; RETURN;
--   END IF;
--   IF EXISTS (
--     SELECT 1 FROM public.gift_receipt_facts v
--     LEFT JOIN public.gift_receipt_facts n
--       ON (n.tenant_id,n.posted_gift_id,n.facts_version) = (v.tenant_id,v.posted_gift_id,v.facts_version+1)
--     WHERE (v.tenant_id,v.posted_gift_id) = (p_tenant,p_gift) AND v.fact_reason = 'void'
--       AND NOT EXISTS (
--         SELECT 1 FROM (
--           SELECT 'dispute' AS reason, d.dispute_id AS reference, d.amount_cents AS amount
--             FROM public.gift_disputes d
--            WHERE (d.tenant_id,d.donation_id,d.provider_account_ref,d.livemode) =
--                  (p_tenant,gift.donation_id,intake.provider_account_ref,intake.livemode)
--              AND d.status = 'won' AND NOT d.loss_posted
--              AND (d.reinstates_void_id,d.reinstatement_fact_id) = (v.id,n.id)
--           UNION ALL
--           SELECT 'refund', r.refund_id, r.amount FROM private.gift_refunds r
--            WHERE (r.tenant_id,r.donation_id,r.account,r.livemode) =
--                  (p_tenant,gift.donation_id,intake.provider_account_ref,intake.livemode)
--              AND r.state = 'failed' AND r.posted
--              AND (r.reinstates_void_id,r.reinstatement_fact_id) = (v.id,n.id)
--         ) proof JOIN public.posted_gift_entries e
--           ON (e.tenant_id,e.posted_gift_id) = (p_tenant,p_gift)
--          AND e.entry_kind = proof.reason || '_reinstatement'
--          AND e.source_key = proof.reference || '/' || e.posted_gift_line_id::text
--          AND e.amount_delta_cents > 0
--         JOIN public.posted_gift_entries reversal
--           ON (reversal.tenant_id,reversal.posted_gift_id,reversal.posted_gift_line_id,reversal.source_key) =
--              (e.tenant_id,e.posted_gift_id,e.posted_gift_line_id,e.source_key)
--          AND reversal.entry_kind = proof.reason || '_reversal'
--          AND reversal.amount_delta_cents = -e.amount_delta_cents
--         WHERE proof.reason = n.fact_reason AND proof.amount = n.total_amount_cents
--         HAVING sum(e.amount_delta_cents) = n.total_amount_cents
--       )
--   ) THEN RETURN NEXT; RETURN; END IF;
--   IF EXISTS (SELECT 1 FROM private.receipt_reissues q
--               WHERE (q.tenant_id,q.posted_gift_id,q.previous_facts_id) = (p_tenant,p_gift,head.id)
--                 AND q.completed_at IS NULL) THEN
--     decision := 'pending_reissue';
--   ELSIF private.publication_safe_receipt_lines(p_tenant,head.lines_snapshot) IS DISTINCT FROM head.lines_snapshot THEN
--     decision := 'unsafe_projection';
--   ELSE
--     decision := 'current';
--     facts_id := head.id;
--     facts_version := head.facts_version;
--   END IF;
--   RETURN NEXT;
-- END $down_source$;
-- DROP FUNCTION private.finalize_preposted_gift_effects(uuid, uuid);
-- DROP FUNCTION private.book_gift_effect_entries(uuid, uuid, uuid, text, bigint, jsonb, text, boolean);
-- Down ends

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.book_gift_effect_entries(
  p_tenant uuid,
  p_gift uuid,
  p_donation uuid,
  p_source text,
  p_amount bigint,
  p_named jsonb,
  p_effect text,
  p_reinstate boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  g public.posted_gifts%ROWTYPE;
  kind text;
  source_prefix text;
  changes jsonb;
BEGIN
  IF p_effect NOT IN ('refund', 'dispute') OR p_effect IS NULL THEN
    RAISE EXCEPTION 'Unknown financial effect' USING ERRCODE = '22023';
  END IF;
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  IF p_source IS NULL OR pg_catalog.btrim(p_source) = '' THEN
    RAISE EXCEPTION 'Missing financial source' USING ERRCODE = '22023';
  END IF;
  IF p_reinstate IS NULL THEN
    RAISE EXCEPTION 'Missing reinstatement flag' USING ERRCODE = '22023';
  END IF;
  IF p_reinstate AND (p_amount IS NULL OR p_amount <= 0) THEN
    RAISE EXCEPTION 'Invalid financial effect amount' USING ERRCODE = '22023';
  END IF;

  SELECT pg.* INTO STRICT g
    FROM public.posted_gifts pg
   WHERE pg.id = p_gift
     AND pg.tenant_id = p_tenant
     AND pg.donation_id = p_donation;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(g.id::text, 2681));

  kind := p_effect || CASE WHEN p_reinstate THEN '_reinstatement' ELSE '_reversal' END;
  source_prefix := p_source || '/';

  IF p_reinstate THEN
    SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id, -e.amount_delta_cents)
      INTO changes
      FROM public.posted_gift_entries e
     WHERE e.tenant_id = p_tenant
       AND e.posted_gift_id = p_gift
       AND e.entry_kind = p_effect || '_reversal'
       AND e.source_key = source_prefix || e.posted_gift_line_id::text;
  ELSE
    SELECT pg_catalog.jsonb_object_agg(a.line_id, -a.cents)
      INTO changes
      FROM private.refund_allocations(p_tenant, p_gift, p_amount, p_named) a;
  END IF;

  IF changes IS NULL THEN
    RAISE EXCEPTION 'Missing payment allocations' USING ERRCODE = '55000';
  END IF;

  IF (
    SELECT pg_catalog.sum(n.value::bigint)
      FROM pg_catalog.jsonb_each_text(changes) n
  ) IS DISTINCT FROM (CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
    RAISE EXCEPTION 'Unbalanced payment allocations' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.posted_gift_entries (
    tenant_id,
    posted_gift_id,
    posted_gift_line_id,
    legal_entity_id,
    currency,
    entry_kind,
    source_key,
    amount_delta_cents
  )
  SELECT p_tenant,
         p_gift,
         n.key::uuid,
         g.legal_entity_id,
         g.currency,
         kind,
         source_prefix || n.key,
         n.value::bigint
    FROM pg_catalog.jsonb_each_text(changes) n
   ORDER BY n.key::uuid;

  RETURN changes;
END $function$;

ALTER FUNCTION private.book_gift_effect_entries(uuid, uuid, uuid, text, bigint, jsonb, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.book_gift_effect_entries(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.book_gift_effect_entries(uuid, uuid, uuid, text, bigint, jsonb, text, boolean)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.book_gift_effect(
  p_tenant uuid,
  p_gift uuid,
  p_donation uuid,
  p_source text,
  p_amount bigint,
  p_named jsonb,
  p_effect text,
  p_reinstate boolean
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  g public.posted_gifts%ROWTYPE;
  prior public.gift_receipt_facts%ROWTYPE;
  next_lines jsonb;
  next_sum bigint;
  next_fact uuid := pg_catalog.gen_random_uuid();
  changes jsonb;
BEGIN
  changes := private.book_gift_effect_entries(
    p_tenant, p_gift, p_donation, p_source, p_amount, p_named, p_effect, p_reinstate
  );
  SELECT pg.* INTO STRICT g
    FROM public.posted_gifts pg
   WHERE pg.id = p_gift
     AND pg.tenant_id = p_tenant
     AND pg.donation_id = p_donation;
  IF g.receipt_eligibility <> 'eligible' THEN RETURN; END IF;
  SELECT f.* INTO prior
    FROM public.gift_receipt_facts f
   WHERE f.tenant_id = p_tenant
     AND f.posted_gift_id = p_gift
   ORDER BY f.facts_version DESC
   LIMIT 1;
  IF prior.id IS NULL THEN
    RAISE EXCEPTION 'Missing initial receipt' USING ERRCODE = '55000';
  END IF;
  SELECT pg_catalog.jsonb_agg(s.item || pg_catalog.jsonb_build_object('amount_cents', s.cents) ORDER BY s.n),
         sum(s.cents)
    INTO next_lines, next_sum
    FROM (
      SELECT x.item,
             x.n,
             (x.item->>'amount_cents')::bigint + COALESCE((changes->>l.id::text)::bigint, 0) AS cents
        FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY x(item, n)
        JOIN public.posted_gift_lines l
          ON l.tenant_id = p_tenant
         AND l.posted_gift_id = p_gift
         AND l.line_number = (x.item->>'line_number')::integer
    ) s;
  IF next_sum IS DISTINCT FROM prior.total_amount_cents + (CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
    RAISE EXCEPTION 'Unbalanced successor receipt' USING ERRCODE = '23514';
  END IF;
  IF p_reinstate AND prior.fact_reason = 'void' THEN
    IF p_effect = 'refund' THEN
      UPDATE private.gift_refunds f
         SET reinstates_void_id = prior.id,
             reinstatement_fact_id = next_fact
        FROM public.donations d
       WHERE d.tenant_id = p_tenant
         AND d.id = p_donation
         AND f.tenant_id = d.tenant_id
         AND f.donation_id = d.id
         AND f.account = d.provider_account_ref
         AND f.livemode = d.livemode
         AND f.refund_id = p_source;
    ELSE
      UPDATE public.gift_disputes c
         SET reinstates_void_id = prior.id,
             reinstatement_fact_id = next_fact
       WHERE c.tenant_id = p_tenant
         AND c.donation_id = p_donation
         AND c.dispute_id = p_source
         AND c.status = 'won'
         AND c.loss_posted;
    END IF;
  END IF;
  PERFORM private.append_posted_gift_successor(
    prior,
    next_fact,
    CASE WHEN next_sum = 0 THEN 'void' ELSE p_effect END,
    next_sum,
    GREATEST(
      0,
      next_sum - (
        SELECT initial.total_amount_cents - initial.tax_deductible_amount_cents
          FROM public.gift_receipt_facts initial
         WHERE initial.tenant_id = p_tenant
           AND initial.posted_gift_id = p_gift
           AND initial.facts_version = 1
      )
    ),
    next_lines
  );
  INSERT INTO private.refund_receipt_corrections(tenant_id, delivery_id, facts_id)
  SELECT l.tenant_id, l.id, next_fact
    FROM public.email_send_logs l
   WHERE l.tenant_id = p_tenant
     AND l.staged_gift_id = g.staged_gift_id
     AND l.purpose IN ('receipt', 'updated_receipt')
     AND l.status IN ('sent', 'submitting', 'unknown')
   ORDER BY l.id FOR NO KEY UPDATE OF l NOWAIT;
  -- A late acceptance can settle an unknown record as sent. A lost response can
  -- no longer claim the superseded bytes for another send.
  UPDATE public.email_send_logs l
     SET status = CASE WHEN l.status = 'pending' THEN 'not_sent' ELSE 'unknown' END,
         error_code = 'receipt_superseded'
   WHERE l.tenant_id = p_tenant
     AND l.id IN (
       SELECT candidate.id
         FROM public.email_send_logs candidate
        WHERE candidate.tenant_id = p_tenant
          AND candidate.staged_gift_id = g.staged_gift_id
          AND candidate.purpose IN ('receipt', 'updated_receipt')
          AND candidate.status IN ('pending', 'submitting')
        ORDER BY candidate.id FOR NO KEY UPDATE SKIP LOCKED
     );
END $function$;

CREATE FUNCTION private.finalize_preposted_gift_effects(
  p_tenant uuid,
  p_gift uuid
)
RETURNS TABLE(
  posted_gift_line_id uuid,
  line_number integer,
  fund_id uuid,
  missionary_id uuid,
  is_fee_cover boolean,
  original_amount_cents bigint,
  net_amount_cents bigint
)
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  g public.posted_gifts%ROWTYPE;
  d RECORD;
  s RECORD;
  c public.gift_disputes%ROWTYPE;
  r private.gift_refunds%ROWTYPE;
  line_count bigint;
  line_total bigint;
  fee_total bigint;
  disputed_total bigint := 0;
  refunded_total bigint := 0;
  net_total bigint := 0;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT pg.* INTO STRICT g
    FROM public.posted_gifts pg
   WHERE pg.tenant_id = p_tenant
     AND pg.id = p_gift;

  IF g.posting_kind <> 'online_intake'
     OR g.recorded_outside_asym
     OR g.import_batch_id IS NOT NULL
     OR g.donation_id IS NULL
     OR g.staged_gift_id IS NULL THEN
    RAISE EXCEPTION 'Online posted gift required.' USING ERRCODE = '22023';
  END IF;

  SELECT dn.id,
         dn.status,
         dn.amount,
         dn.currency,
         dn.refund_amount,
         dn.intake_format,
         dn.legal_entity_id,
         dn.payment_account_binding_id,
         dn.provider_account_ref,
         dn.livemode,
         dn.stripe_payment_intent_id
    INTO STRICT d
    FROM public.donations dn
   WHERE dn.tenant_id = p_tenant
     AND dn.id = g.donation_id
     FOR NO KEY UPDATE;

  SELECT sg.id,
         sg.donation_id,
         sg.donor_id,
         sg.legal_entity_id,
         sg.amount,
         sg.currency,
         sg.status,
         sg.intake_format
    INTO STRICT s
    FROM public.staged_gifts sg
   WHERE sg.tenant_id = p_tenant
     AND sg.id = g.staged_gift_id
     FOR UPDATE;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(g.id::text, 2681));

  IF d.intake_format <> 'line_based'
     OR s.intake_format <> 'line_based'
     OR s.donation_id IS DISTINCT FROM d.id
     OR (d.legal_entity_id, d.payment_account_binding_id, d.amount, d.currency) IS DISTINCT FROM
        (g.legal_entity_id, g.payment_account_binding_id, g.amount, g.currency)
     OR (s.legal_entity_id, s.donor_id, s.amount, s.currency) IS DISTINCT FROM
        (g.legal_entity_id, g.donor_id, g.amount, g.currency) THEN
    RAISE EXCEPTION 'Posted gift anchor mismatch.' USING ERRCODE = '23514';
  END IF;

  IF d.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid' USING ERRCODE = '23514';
  END IF;

  IF s.status IN ('posted', 'refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.gift_receipt_facts f
     WHERE f.tenant_id = p_tenant
       AND f.posted_gift_id = p_gift
  ) THEN
    RAISE EXCEPTION 'Receipt facts already exist.' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.posted_gift_entries e
     WHERE e.tenant_id = p_tenant
       AND e.posted_gift_id = p_gift
  ) THEN
    RAISE EXCEPTION 'Posted gift entries already exist.' USING ERRCODE = '55000';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(l.amount), 0),
         COALESCE(pg_catalog.sum(l.amount) FILTER (WHERE l.is_fee_cover), 0)
    INTO line_count, line_total, fee_total
    FROM public.posted_gift_lines l
   WHERE l.tenant_id = p_tenant
     AND l.posted_gift_id = p_gift;

  IF line_count < 1 OR line_total <> g.amount OR fee_total <> g.fee_cover_amount_cents THEN
    RAISE EXCEPTION 'Posted gift lines unbalanced.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds h
     WHERE h.tenant_id = p_tenant
       AND h.staged_gift_id = g.staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.gift_disputes gd
     WHERE gd.tenant_id = p_tenant
       AND gd.donation_id = g.donation_id
       AND gd.status = 'open'
  ) THEN
    RAISE EXCEPTION 'Posting waits for the open dispute.' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.gift_refunds gf
     WHERE gf.tenant_id = p_tenant
       AND gf.donation_id = g.donation_id
       AND gf.state = 'pending'
  ) OR EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts ra
     WHERE ra.tenant_id = p_tenant
       AND ra.donation_id = g.donation_id
       AND (
         ra.state = 'claimed'
         OR (
           ra.state = 'finalized'
           AND COALESCE(ra.provider_outcome->>'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved' USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts ra
     WHERE ra.tenant_id = p_tenant
       AND ra.donation_id = g.donation_id
       AND ra.state = 'finalized'
       AND COALESCE(ra.provider_outcome->>'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
       AND NOT EXISTS (
         SELECT 1
           FROM private.gift_refunds gf
          WHERE gf.tenant_id = ra.tenant_id
            AND gf.donation_id = ra.donation_id
            AND gf.account = d.provider_account_ref
            AND gf.livemode = d.livemode
            AND gf.refund_id = ra.provider_reference_id
            AND gf.amount = ra.requested_amount
            AND gf.state = 'confirmed'
            AND gf.currency = g.currency
            AND NOT gf.posted
            AND COALESCE(ra.provider_outcome->>'status', '') IN ('succeeded', 'local_update_failed')
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed' USING ERRCODE = '23514';
  END IF;

  IF (
    d.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events ev
       WHERE ev.tenant_id = p_tenant
         AND ev.processing_status NOT IN ('processed', 'ignored')
         AND ev.provider_account_id = d.provider_account_ref
         AND ev.livemode = d.livemode
         AND (
           ev.event_type LIKE 'charge.refund%'
           OR ev.event_type LIKE 'refund.%'
           OR ev.event_type LIKE 'charge.dispute.%'
         )
         AND ev.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links tl
      JOIN public.mission_control_tasks mt
        ON mt.id = tl.task_id
       AND mt.tenant_id = p_tenant
     WHERE tl.tenant_id = p_tenant
       AND tl.record_type = 'donation'
       AND tl.record_id = g.donation_id::text
       AND mt.issue_type = 'payment_event_deferred'
       AND mt.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event' USING ERRCODE = '23514';
  END IF;

  -- Process pre-post losses then confirmed unposted refunds in deterministic
  -- existing trigger order (disputes before refunds), locking each row once.
  FOR c IN
    SELECT gd.*
      FROM public.gift_disputes gd
     WHERE gd.tenant_id = p_tenant
       AND gd.donation_id = g.donation_id
       AND gd.status = 'lost'
       AND NOT gd.loss_posted
     ORDER BY gd.id
     FOR UPDATE
  LOOP
    IF (c.provider_account_ref, c.livemode, c.currency) IS DISTINCT FROM
       (d.provider_account_ref, d.livemode, g.currency) THEN
      RAISE EXCEPTION 'Pre-posted dispute anchor mismatch.' USING ERRCODE = '23514';
    END IF;
    PERFORM private.book_gift_effect_entries(
      c.tenant_id, g.id, c.donation_id, c.dispute_id, c.amount_cents, NULL, 'dispute', false
    );
    UPDATE public.gift_disputes gd
       SET loss_posted = true
     WHERE gd.tenant_id = p_tenant
       AND gd.id = c.id;
    disputed_total := disputed_total + c.amount_cents;
  END LOOP;

  FOR r IN
    SELECT gf.*
      FROM private.gift_refunds gf
     WHERE gf.tenant_id = p_tenant
       AND gf.donation_id = g.donation_id
       AND gf.state = 'confirmed'
       AND NOT gf.posted
     ORDER BY gf.first_event_id, gf.refund_id
     FOR UPDATE
  LOOP
    IF (r.account, r.livemode, r.currency) IS DISTINCT FROM
       (d.provider_account_ref, d.livemode, g.currency) THEN
      RAISE EXCEPTION 'Pre-posted refund anchor mismatch.' USING ERRCODE = '23514';
    END IF;
    PERFORM private.book_gift_effect_entries(
      p_tenant, g.id, r.donation_id, r.refund_id, r.amount, r.named_lines, 'refund', false
    );
    UPDATE private.gift_refunds gf
       SET posted = true
     WHERE gf.tenant_id = p_tenant
       AND gf.account = r.account
       AND gf.livemode = r.livemode
       AND gf.refund_id = r.refund_id;
    refunded_total := refunded_total + r.amount;
  END LOOP;

  IF COALESCE(d.refund_amount, 0) > refunded_total THEN
    RAISE EXCEPTION 'Unmatched pre-posted refund amount.' USING ERRCODE = '23514';
  END IF;

  IF refunded_total > 0 AND COALESCE(d.refund_amount, 0) IS DISTINCT FROM refunded_total THEN
    UPDATE public.donations dn
       SET refund_amount = refunded_total,
           refunded_at = pg_catalog.now()
     WHERE dn.tenant_id = p_tenant
       AND dn.id = g.donation_id;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.posted_gift_lines l
     WHERE l.tenant_id = p_tenant
       AND l.posted_gift_id = p_gift
       AND l.amount + COALESCE((
         SELECT pg_catalog.sum(e.amount_delta_cents)
           FROM public.posted_gift_entries e
          WHERE e.tenant_id = p_tenant
            AND e.posted_gift_id = p_gift
            AND e.posted_gift_line_id = l.id
       ), 0) < 0
  ) THEN
    RAISE EXCEPTION 'Negative pre-posted line balance.' USING ERRCODE = '23514';
  END IF;

  SELECT g.amount + COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)
    INTO net_total
    FROM public.posted_gift_entries e
   WHERE e.tenant_id = p_tenant
     AND e.posted_gift_id = p_gift;

  IF net_total IS DISTINCT FROM g.amount - disputed_total - refunded_total THEN
    RAISE EXCEPTION 'Unbalanced pre-posted gift finalization.' USING ERRCODE = '23514';
  END IF;

  IF net_total <= 0 THEN
    RAISE EXCEPTION 'Pre-posted reversals exhaust gift balance.' USING ERRCODE = '23514';
  END IF;

  RETURN QUERY
  SELECT l.id,
         l.line_number,
         l.fund_id,
         l.missionary_id,
         l.is_fee_cover,
         l.amount,
         (l.amount + COALESCE((
           SELECT pg_catalog.sum(e.amount_delta_cents)
             FROM public.posted_gift_entries e
            WHERE e.tenant_id = p_tenant
              AND e.posted_gift_id = p_gift
              AND e.posted_gift_line_id = l.id
         ), 0))::bigint
    FROM public.posted_gift_lines l
   WHERE l.tenant_id = p_tenant
     AND l.posted_gift_id = p_gift
   ORDER BY l.line_number;
END $function$;

ALTER FUNCTION private.finalize_preposted_gift_effects(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.finalize_preposted_gift_effects(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.finalize_preposted_gift_effects(uuid, uuid)
  TO tenant_guard;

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

COMMIT;
