-- AL-2671: what the donor will see, before a correction is confirmed.
--
-- The contribution contract asks that staff read the consequence for the donor
-- before they confirm a correction. The panel had nothing to read it from.
--
-- 1. private.receipt_version_reason is the one rule for the receipt: whether a
--    change writes a new version of it, and whether that version takes it back.
--    private.write_posted_correction and private.book_gift_effect held the rule
--    in their bodies. Both now call it. What they write does not change.
-- 2. private.posted_change_effect answers what one change does to the gift in
--    the donor's giving history (amount, purposes, name, refunded amount or a
--    void) and to its receipt. It takes the amounts from
--    private.amount_correction_split and private.refund_allocations, the names
--    from private.donor_worker_designation, and the receipt from 1. It gives the
--    purposes before and after as the donor's gift page gives them, so the donor
--    portal's own rule reads both. A refund is answered by itself; what follows
--    when the refunds that wait for Stripe go through too is a second answer. A
--    change that the command refuses is refused here as well.
-- 3. public.preview_posted_gift_change gives staff that answer for a change they
--    are about to make, or for a pending request they may decide. It asks for
--    the capabilities of the command it stands before, checks the gift revision
--    and writes no row. The version in its answer names what was shown;
--    20270357366757_al2671_reviewed_corrections.sql compares it.
--
-- The running release keeps working: the two replaced functions keep signature,
-- owner, marks, grants and search_path, and everything else is added.
--
-- No table, column, index, trigger, policy or row changes.
--
-- Recovery. This file can run twice. Everything commits together. If it
-- committed but its ledger row is missing, run it again. It has committed when
-- this read-only check is true: SELECT pg_catalog.to_regprocedure(
-- 'public.preview_posted_gift_change(uuid,integer,text,jsonb,uuid)') IS NOT NULL.
--
-- Down: rollback_20270357366756_al2671_donor_consequence_preview.sql

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.receipt_version_reason(p_change text, p_current_reason text, p_total_cents bigint)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT CASE
           WHEN p_current_reason IS NULL THEN NULL
           WHEN p_change IN ('refund', 'dispute') THEN
             CASE WHEN p_total_cents = 0 THEN 'void' ELSE p_change END
           WHEN p_change = 'anonymity_correction' OR p_current_reason = 'void' THEN NULL
           WHEN p_change = 'imported_void' THEN 'void'
           ELSE 'correction'
         END
$function$;
REVOKE ALL ON FUNCTION private.receipt_version_reason(text, text, bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.receipt_version_reason(text, text, bigint) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.write_posted_correction(ctx tenant_guard.command_context, p_gift uuid, p_revision integer, p_command uuid, p_action text, p_proposal jsonb, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE

  gift public.posted_gifts%ROWTYPE;
  state private.posted_gift_revision_state%ROWTYPE;
  prior public.gift_receipt_facts%ROWTYPE;
  replay public.posted_gift_successors%ROWTYPE;
  line private.posted_gift_current_lines%ROWTYPE;
  target public.funds%ROWTYPE;
  successor uuid;
  digest bytea;
  reason text;
  designated bigint; fee_remaining bigint;
  delta bigint := 0;
  label text;
  anonymous boolean;
  next_lines jsonb;
  next_total bigint;
  voided jsonb;
  receipt_reason text;
BEGIN
  IF ctx.tenant_id IS DISTINCT FROM authz.request_tenant_id() OR ctx.assignment_id IS DISTINCT FROM authz.request_assignment_id()
    OR ctx.actor_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Staff context changed' USING ERRCODE='42501'; END IF;
  reason:=p_reason;
  SELECT g.* INTO gift FROM public.posted_gifts g WHERE g.tenant_id=ctx.tenant_id AND g.id=p_gift;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  IF p_command IS NULL OR p_revision IS NULL OR p_revision < 0 OR pg_catalog.jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid correction request.' USING ERRCODE='22023';
  END IF;
  IF p_action='fund_correction' AND COALESCE(p_proposal->>'fundId','') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'Invalid target fund.' USING ERRCODE='22023';
  END IF;
  IF p_action IN ('designation_correction','fund_correction') THEN
    -- Restriction takes the worker lock before serializing the gift.
    PERFORM p.id FROM public.parties p JOIN public.missionaries m ON m.tenant_id=p.tenant_id AND m.party_id=p.id
     WHERE p.tenant_id=ctx.tenant_id AND m.id IN (
       SELECT v.missionary_id FROM private.posted_gift_current_lines v
        WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
       UNION ALL SELECT f.missionary_id FROM public.funds f WHERE f.tenant_id=ctx.tenant_id AND f.id::text=p_proposal->>'fundId'
     ) ORDER BY p.id FOR SHARE OF p;
  END IF;
  IF gift.donation_id IS NOT NULL THEN
    PERFORM 1 FROM public.donations d WHERE d.tenant_id=ctx.tenant_id AND d.id=gift.donation_id FOR NO KEY UPDATE;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift::text,2681));
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN
    label := pg_catalog.btrim(p_proposal->>'designation', E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
    p_proposal := pg_catalog.jsonb_set(p_proposal,'{designation}',pg_catalog.to_jsonb(label));
  END IF;
  digest := pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(p_revision,p_action,p_proposal,reason,ctx.actor_id,ctx.assignment_id)::text,'UTF8'));
  SELECT s.* INTO replay FROM public.posted_gift_successors s
   WHERE s.tenant_id=ctx.tenant_id AND s.posted_gift_id=p_gift AND s.command_id=p_command;
  IF FOUND THEN
    IF replay.command_digest<>digest THEN
      RAISE EXCEPTION 'Command already used for a different correction.' USING ERRCODE='23505';
    END IF;
    RETURN replay.id;
  END IF;
  SELECT s.* INTO STRICT state FROM private.posted_gift_revision_state s WHERE s.tenant_id=ctx.tenant_id AND s.posted_gift_id=p_gift;
  IF p_action<>'anonymity_correction' AND EXISTS (SELECT 1 FROM private.posted_refund_reservations r
    WHERE r.tenant_id=ctx.tenant_id AND r.posted_gift_id=p_gift AND r.state='held') THEN
    RAISE EXCEPTION 'Refund pending for this gift' USING ERRCODE='55000'; END IF;
  IF p_revision IS DISTINCT FROM state.revision THEN RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001'; END IF;
  IF state.is_void THEN RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000'; END IF;
  SELECT f.* INTO prior FROM public.gift_receipt_facts f WHERE f.tenant_id=ctx.tenant_id AND f.posted_gift_id=p_gift
   ORDER BY f.facts_version DESC LIMIT 1;
  IF gift.receipt_eligibility='eligible' AND prior.id IS NULL THEN
    RAISE EXCEPTION 'Initial receipt facts missing.' USING ERRCODE='55000';
  END IF;
  SELECT pg_catalog.sum(v.effective_amount_cents) INTO STRICT designated FROM private.posted_gift_current_lines v
   WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift;
  IF designated IS NULL THEN RAISE EXCEPTION 'Missing allocation.' USING ERRCODE='55000'; END IF;

  IF p_action IN ('fund_correction','designation_correction') THEN
    BEGIN
      SELECT v.* INTO STRICT line FROM private.posted_gift_current_lines v
       WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
         AND (NOT p_proposal ? 'lineId' OR v.posted_gift_line_id=(p_proposal->>'lineId')::uuid);
    EXCEPTION WHEN no_data_found OR too_many_rows OR invalid_text_representation THEN
      RAISE EXCEPTION 'Select one allocation of this gift.' USING ERRCODE='22023';
    END;
  END IF;
  CASE p_action
    WHEN 'amount_correction' THEN
      IF (p_proposal - 'amountCents'='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number'
          AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid corrected amount.' USING ERRCODE='22023';
      END IF;
      next_total := (p_proposal->>'amountCents')::bigint;
      SELECT coalesce(sum(l.amount+coalesce((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
       WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0)),0) INTO fee_remaining
       FROM public.posted_gift_lines l WHERE l.tenant_id=ctx.tenant_id AND l.posted_gift_id=p_gift AND l.is_fee_cover;
      IF next_total<=fee_remaining THEN
        RAISE EXCEPTION 'A correction needs positive designated money.' USING ERRCODE='22023';
      END IF;
      IF gift.donation_id IS NOT NULL AND next_total<fee_remaining+designated
         AND private.dispute_cash_margin(ctx.tenant_id,gift.donation_id,NULL,NULL,NULL,next_total)<0 THEN
        RAISE EXCEPTION 'The corrected gift must cover its active reservations.' USING ERRCODE='22023';
      END IF;
      delta := next_total-fee_remaining-designated;
    WHEN 'fund_correction' THEN
      IF (p_proposal - ARRAY['fundId','lineId']='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'fundId')='string') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid fund transfer.' USING ERRCODE='22023';
      END IF;
      SELECT f.* INTO target FROM public.funds f WHERE f.tenant_id=ctx.tenant_id AND f.id=(p_proposal->>'fundId')::uuid
       AND f.legal_entity_id=gift.legal_entity_id AND f.currency=gift.currency AND f.is_active AND f.public_visibility<>'hidden' AND NOT f.is_reserved_fee_cover FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Fund not available.' USING ERRCODE='P0002'; END IF;
      IF line.effective_amount_cents=0 OR target.id IS NOT DISTINCT FROM line.fund_id THEN
        RAISE EXCEPTION 'Choose a different fund for a positive allocation.' USING ERRCODE='22023';
      END IF;
    WHEN 'designation_correction' THEN
      IF (p_proposal - ARRAY['designation','lineId']='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string'
          AND pg_catalog.length(label) BETWEEN 1 AND 200) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid designation.' USING ERRCODE='22023';
      END IF;
    WHEN 'anonymity_correction' THEN
      IF (p_proposal - 'anonymous'='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'anonymous')='boolean') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid anonymity choice.' USING ERRCODE='22023';
      END IF;
      anonymous := (p_proposal->>'anonymous')::boolean;
    WHEN 'imported_void' THEN
      IF gift.posting_kind<>'import' OR p_proposal<>'{}'::jsonb THEN
        RAISE EXCEPTION 'An imported gift is required.' USING ERRCODE='22023';
      END IF;
      SELECT -(gift.amount + COALESCE(pg_catalog.sum(e.amount_delta_cents),0)) INTO delta
        FROM public.posted_gift_entries e
       WHERE e.tenant_id=ctx.tenant_id AND e.posted_gift_id=p_gift;
      -- Once the successor stands every balance reads zero, so what is left on
      -- each line, fee cover included, is read before it is written.
      SELECT pg_catalog.jsonb_object_agg(b.posted_gift_line_id,b.cents) FILTER (WHERE b.cents<>0)
        INTO voided FROM private.posted_refundable_balances(ctx.tenant_id,p_gift) b;
      IF (SELECT pg_catalog.sum(v.value::bigint) FROM pg_catalog.jsonb_each_text(voided) v) IS DISTINCT FROM -delta THEN
        RAISE EXCEPTION 'Unbalanced void.' USING ERRCODE='23514';
      END IF;
    ELSE RAISE EXCEPTION 'Unknown correction.' USING ERRCODE='22023';
  END CASE;

  INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,command_digest,
    action,posted_gift_line_id,previous_fund_id,fund_id,designation,is_anonymous,reason,actor_user_id,actor_assignment_id)
  VALUES (ctx.tenant_id,p_gift,state.revision+1,state.successor_id,p_command,digest,p_action,line.posted_gift_line_id,
    CASE WHEN target.id IS NOT NULL THEN line.fund_id END,target.id,label,anonymous,reason,ctx.actor_id,ctx.assignment_id)
  RETURNING id INTO successor;
  IF target.id IS NOT NULL THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    VALUES (ctx.tenant_id,p_gift,line.posted_gift_line_id,gift.legal_entity_id,gift.currency,'correction_delta',
      -line.effective_amount_cents,successor::text||':from',ctx.actor_id,ctx.assignment_id,reason),
      (ctx.tenant_id,p_gift,line.posted_gift_line_id,gift.legal_entity_id,gift.currency,'correction_delta',
       line.effective_amount_cents,successor::text||':to',ctx.actor_id,ctx.assignment_id,reason);
  ELSIF p_action='amount_correction' AND delta<>0 THEN
    -- Fix the correction on its lines at this revision. Subsequent debits subtract
    -- from these cents once and cannot redistribute an earlier correction.
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    SELECT ctx.tenant_id,p_gift,a.id,gift.legal_entity_id,gift.currency,'correction_delta',
      a.adjustment,successor::text||':'||a.id,ctx.actor_id,ctx.assignment_id,reason
    FROM (
      SELECT s.line_id AS id,s.line_number,s.cents-s.balance AS adjustment
      FROM private.designated_split(ctx.tenant_id,p_gift,next_total-fee_remaining) s
    ) a WHERE a.adjustment<>0 ORDER BY a.line_number;
  ELSIF p_action='imported_void' THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    SELECT ctx.tenant_id,p_gift,l.id,gift.legal_entity_id,gift.currency,'void',
      -(voided->>l.id::text)::bigint,successor::text||':'||l.id,ctx.actor_id,ctx.assignment_id,reason
      FROM public.posted_gift_lines l
     WHERE l.tenant_id=ctx.tenant_id AND l.posted_gift_id=p_gift AND voided ? l.id::text
     ORDER BY l.line_number;
  END IF;

  receipt_reason := private.receipt_version_reason(p_action,prior.fact_reason,NULL);
  IF receipt_reason IS NOT NULL THEN
    SELECT pg_catalog.jsonb_agg(
      (CASE WHEN v.posted_gift_line_id=line.posted_gift_line_id AND target.id IS NOT NULL THEN
        (snapshot - 'restriction_class') || pg_catalog.jsonb_build_object('fund_id',target.id,'missionary_id',v.missionary_id,
          'label',CASE WHEN v.missionary_id IS NULL THEN target.name ELSE private.worker_public_name_for(ctx.tenant_id,v.missionary_id) END)
          || CASE WHEN target.fund_kind='organization' THEN pg_catalog.jsonb_build_object('restriction_class',target.restriction_class) ELSE '{}'::jsonb END
       WHEN v.posted_gift_line_id=line.posted_gift_line_id AND label IS NOT NULL THEN
         snapshot || pg_catalog.jsonb_build_object('label',v.designation)
       ELSE snapshot END) || pg_catalog.jsonb_build_object('amount_cents',CASE WHEN p_action='imported_void' THEN 0
         ELSE COALESCE(v.effective_amount_cents,(snapshot->>'amount_cents')::bigint) END)
       ORDER BY n)
      INTO next_lines FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY item(snapshot,n)
      LEFT JOIN private.posted_gift_current_lines v ON v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
       AND v.line_number=(snapshot->>'line_number')::integer;
    SELECT pg_catalog.sum((item->>'amount_cents')::bigint) INTO next_total FROM pg_catalog.jsonb_array_elements(next_lines) item;
    PERFORM private.append_posted_gift_successor(prior,pg_catalog.gen_random_uuid(),
      receipt_reason,next_total,
      GREATEST(0::bigint,next_total-(prior.total_amount_cents-prior.tax_deductible_amount_cents)),next_lines);
  END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(ctx.tenant_id,ctx.actor_id,'posted_gift_corrected','posted_gift',p_gift::text,
    pg_catalog.jsonb_build_object('successor_id',successor,'action',p_action,'revision',state.revision+1));
  RETURN successor;
END $function$;

CREATE OR REPLACE FUNCTION private.book_gift_effect(p_tenant uuid, p_gift uuid, p_donation uuid, p_source text, p_amount bigint, p_named jsonb, p_effect text, p_reinstate boolean)
 RETURNS void
 LANGUAGE plpgsql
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
    private.receipt_version_reason(p_effect, prior.fact_reason, next_sum),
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
  PERFORM 1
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

CREATE OR REPLACE FUNCTION private.receipt_change(p_current_reason text, p_next_reason text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO ''
AS $function$
  SELECT CASE
           WHEN p_current_reason IS NULL OR p_current_reason = 'void' THEN 'none'
           WHEN p_next_reason IS NULL THEN 'unchanged'
           WHEN p_next_reason = 'void' THEN 'withdrawn'
           ELSE 'replaced'
         END
$function$;
REVOKE ALL ON FUNCTION private.receipt_change(text, text) FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.posted_change_effect(p_tenant_id uuid, p_gift_id uuid, p_action text, p_proposal jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_gift record;
  v_line record;
  v_target public.funds%ROWTYPE;
  v_intake record;
  v_cents bigint;
  v_shown bigint;
  v_next_shown bigint;
  v_receipt_reason text;
  v_receipt_total bigint;
  v_label text;
  v_lines jsonb;
  v_next_lines jsonb;
  v_fee_cents bigint;
  v_changes jsonb := '{}'::jsonb;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  SELECT g.legal_entity_id, g.currency, g.posting_kind, g.donation_id, g.receipt_eligibility, s.is_void, s.is_anonymous,
         COALESCE(d.refund_amount, 0)::bigint AS refunded,
         COALESCE((
           SELECT pg_catalog.sum(c.amount_cents)
             FROM public.gift_disputes AS c
            WHERE c.tenant_id = g.tenant_id
              AND c.donation_id = g.donation_id
              AND c.loss_posted
              AND c.status = 'lost'
         ), 0)::bigint AS reversed,
         COALESCE((
           SELECT pg_catalog.sum(r.amount)
             FROM private.posted_refund_reservations AS r
            WHERE r.tenant_id = g.tenant_id
              AND r.posted_gift_id = g.id
              AND r.state = 'held'
         ), 0)::bigint AS waiting
    INTO v_gift
    FROM public.posted_gifts AS g
    JOIN private.posted_gift_revision_state AS s
      ON s.tenant_id = g.tenant_id
     AND s.posted_gift_id = g.id
    LEFT JOIN public.donations AS d
      ON d.tenant_id = g.tenant_id
     AND d.id = g.donation_id
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_gift_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_gift.is_void THEN
    RAISE EXCEPTION 'Gift already voided.' USING ERRCODE = '55000';
  END IF;
  IF p_action NOT IN ('refund', 'anonymity_correction') AND v_gift.waiting > 0 THEN
    RAISE EXCEPTION 'Refund pending for this gift' USING ERRCODE = '55000';
  END IF;

  SELECT f.fact_reason, f.total_amount_cents
    INTO v_receipt_reason, v_receipt_total
    FROM public.gift_receipt_facts AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.posted_gift_id = p_gift_id
   ORDER BY f.facts_version DESC
   LIMIT 1;
  IF v_gift.receipt_eligibility = 'eligible' AND v_receipt_reason IS NULL THEN
    RAISE EXCEPTION 'Initial receipt facts missing.' USING ERRCODE = '55000';
  END IF;

  IF p_action IN ('amount_correction', 'refund') THEN
    IF (p_proposal - CASE WHEN p_action = 'refund' THEN ARRAY['amountCents', 'lines'] ELSE ARRAY['amountCents'] END = '{}'::jsonb
        AND pg_catalog.jsonb_typeof(p_proposal -> 'amountCents') = 'number'
        AND (p_proposal ->> 'amountCents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
      RAISE EXCEPTION '%', CASE WHEN p_action = 'refund' THEN 'Invalid refund amount' ELSE 'Invalid corrected amount.' END
        USING ERRCODE = '22023';
    END IF;
    v_cents := (p_proposal ->> 'amountCents')::bigint;
  END IF;

  IF p_action IN ('fund_correction', 'designation_correction') THEN
    BEGIN
      SELECT v.posted_gift_line_id AS id, v.fund_id, v.missionary_id, v.effective_amount_cents AS cents
        INTO STRICT v_line
        FROM private.posted_gift_current_lines AS v
       WHERE v.tenant_id = p_tenant_id
         AND v.posted_gift_id = p_gift_id
         AND (NOT p_proposal ? 'lineId' OR v.posted_gift_line_id = (p_proposal ->> 'lineId')::uuid);
    EXCEPTION WHEN no_data_found OR too_many_rows OR invalid_text_representation THEN
      RAISE EXCEPTION 'Select one allocation of this gift.' USING ERRCODE = '22023';
    END;
  END IF;

  IF p_action IN ('amount_correction', 'fund_correction', 'designation_correction') THEN
    -- The purposes of the gift with the names and the given amounts of
    -- public.donor_portal_gift_page. The donor portal decides from them how a
    -- gift reads, so the same rule there answers for before and after.
    v_shown := private.posted_gift_present_cents(p_tenant_id, p_gift_id) + v_gift.refunded + v_gift.reversed;
    v_next_shown := v_shown;
    SELECT pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', t.id,
               'fund_id', t.fund_id,
               'fund_name', name.label,
               'missionary_id', t.missionary_id,
               'worker_public_name', CASE WHEN t.missionary_id IS NOT NULL THEN name.label END,
               'given_amount_cents', given.cents
             ) ORDER BY t.line_number) FILTER (WHERE NOT t.is_fee_cover),
           COALESCE(pg_catalog.sum(given.cents) FILTER (WHERE t.is_fee_cover), 0)::bigint
      INTO v_lines, v_fee_cents
      FROM private.posted_gift_line_targets AS t
      LEFT JOIN public.funds AS f
        ON f.tenant_id = t.tenant_id
       AND f.id = t.fund_id
     CROSS JOIN LATERAL (
       SELECT CASE WHEN t.missionary_id IS NULL THEN COALESCE(t.designation, f.name)
                   ELSE private.donor_worker_designation(p_tenant_id, t.missionary_id, t.designation)
              END AS label
     ) AS name
     CROSS JOIN LATERAL (
       SELECT GREATEST(0, t.amount + COALESCE((
                SELECT pg_catalog.sum(e.amount_delta_cents)
                  FROM public.posted_gift_entries AS e
                 WHERE e.tenant_id = t.tenant_id
                   AND e.posted_gift_id = t.posted_gift_id
                   AND e.posted_gift_line_id = t.id
                   AND e.entry_kind NOT IN (
                     'refund_reversal', 'refund_reinstatement',
                     'dispute_reversal', 'dispute_reinstatement', 'void'
                   )
              ), 0))::bigint AS cents
     ) AS given
     WHERE t.tenant_id = p_tenant_id
       AND t.posted_gift_id = p_gift_id;
  END IF;

  CASE p_action
    WHEN 'amount_correction' THEN
      v_next_shown := v_cents + v_gift.refunded + v_gift.reversed;
      SELECT pg_catalog.jsonb_agg(
               line.value || pg_catalog.jsonb_build_object(
                 'given_amount_cents',
                 GREATEST(0, (line.value ->> 'given_amount_cents')::bigint + COALESCE(a.cents, 0))
               ) ORDER BY line.ord)
        INTO v_next_lines
        FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS line(value, ord)
        LEFT JOIN private.amount_correction_split(p_tenant_id, p_gift_id, v_cents) AS a
          ON a.line_id::text = line.value ->> 'id';
    WHEN 'refund' THEN
      -- The refusals of private.reserve_posted_refund, in its order.
      SELECT d.id, d.status, d.stripe_payment_intent_id, d.livemode, b.status AS binding
        INTO v_intake
        FROM public.posted_gifts AS g
        JOIN public.donations AS d
          ON d.tenant_id = g.tenant_id
         AND d.id = g.donation_id
        JOIN public.payment_account_bindings AS b
          ON b.tenant_id = d.tenant_id
         AND b.id = d.payment_account_binding_id
         AND b.provider_account_ref = d.provider_account_ref
         AND b.livemode = d.livemode
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_gift_id
         AND g.posting_kind = 'online_intake';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Online gift not found' USING ERRCODE = 'P0002';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM private.staff_refund_activation AS a WHERE a.tenant_id = p_tenant_id)
         OR v_intake.livemode IS DISTINCT FROM false
         OR v_intake.binding NOT IN ('active', 'restricted')
         OR v_intake.status <> 'completed'
         OR v_intake.stripe_payment_intent_id IS NULL THEN
        RAISE EXCEPTION 'Refund unavailable' USING ERRCODE = '55000';
      END IF;
      IF EXISTS (
        SELECT 1
          FROM public.gift_disputes AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.donation_id = v_intake.id
           AND c.status = 'open'
      ) THEN
        RAISE EXCEPTION 'Gift has an open dispute' USING ERRCODE = '55000';
      END IF;
      IF v_cents > private.available_dispute_cents(p_tenant_id, v_intake.id, NULL, NULL, NULL) THEN
        RAISE EXCEPTION 'Refund exceeds available balance' USING ERRCODE = '22023';
      END IF;
      IF p_proposal ? 'lines'
         AND private.valid_refund_lines(p_tenant_id, p_gift_id, v_cents, p_proposal -> 'lines') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid refund allocations' USING ERRCODE = '22023';
      END IF;
      PERFORM 1 FROM private.refund_allocations(p_tenant_id, p_gift_id, v_cents, p_proposal -> 'lines');
      -- A refund that waits for Stripe may still fail, so this one is answered
      -- by itself, and once more with the waiting ones on top.
      v_changes := pg_catalog.jsonb_build_object(
        'refunded', pg_catalog.jsonb_build_object('from', v_gift.refunded, 'to', v_gift.refunded + v_cents),
        'later', CASE WHEN v_gift.waiting > 0 THEN pg_catalog.jsonb_build_object(
          'waitingCents', v_gift.waiting,
          'refundedCents', v_gift.refunded + v_cents + v_gift.waiting,
          'receipt', private.receipt_change(
            v_receipt_reason,
            private.receipt_version_reason('refund', v_receipt_reason, v_receipt_total - v_cents - v_gift.waiting)
          )
        ) END
      );
    WHEN 'fund_correction' THEN
      IF COALESCE(p_proposal ->> 'fundId', '') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'Invalid target fund.' USING ERRCODE = '22023';
      END IF;
      IF (p_proposal - ARRAY['fundId', 'lineId'] = '{}'::jsonb
          AND pg_catalog.jsonb_typeof(p_proposal -> 'fundId') = 'string') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid fund transfer.' USING ERRCODE = '22023';
      END IF;
      SELECT f.* INTO v_target
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = (p_proposal ->> 'fundId')::uuid
         AND f.legal_entity_id = v_gift.legal_entity_id
         AND f.currency = v_gift.currency
         AND f.is_active
         AND f.public_visibility <> 'hidden'
         AND NOT f.is_reserved_fee_cover;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Choose a fund this gift can move to.' USING ERRCODE = '22023';
      END IF;
      IF v_line.cents = 0 OR v_target.id IS NOT DISTINCT FROM v_line.fund_id THEN
        RAISE EXCEPTION 'Choose a different fund for a positive allocation.' USING ERRCODE = '22023';
      END IF;
      v_label := CASE WHEN v_target.missionary_id IS NULL THEN v_target.name
                      ELSE private.donor_worker_designation(p_tenant_id, v_target.missionary_id, NULL)
                 END;
      v_line.fund_id := v_target.id;
      v_line.missionary_id := v_target.missionary_id;
    WHEN 'designation_correction' THEN
      v_label := pg_catalog.btrim(
        p_proposal ->> 'designation',
        E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
      );
      IF (p_proposal - ARRAY['designation', 'lineId'] = '{}'::jsonb
          AND pg_catalog.jsonb_typeof(p_proposal -> 'designation') = 'string'
          AND pg_catalog.length(v_label) BETWEEN 1 AND 200) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid designation.' USING ERRCODE = '22023';
      END IF;
      IF v_line.missionary_id IS NOT NULL THEN
        v_label := private.donor_worker_designation(p_tenant_id, v_line.missionary_id, v_label);
      END IF;
    WHEN 'anonymity_correction' THEN
      IF (p_proposal - 'anonymous' = '{}'::jsonb
          AND pg_catalog.jsonb_typeof(p_proposal -> 'anonymous') = 'boolean') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid anonymity choice.' USING ERRCODE = '22023';
      END IF;
      v_changes := pg_catalog.jsonb_build_object(
        'anonymous', pg_catalog.jsonb_build_object(
          'from', v_gift.is_anonymous,
          'to', (p_proposal ->> 'anonymous')::boolean
        )
      );
    WHEN 'imported_void' THEN
      IF v_gift.posting_kind <> 'import' OR p_proposal <> '{}'::jsonb THEN
        RAISE EXCEPTION 'An imported gift is required.' USING ERRCODE = '22023';
      END IF;
      v_changes := pg_catalog.jsonb_build_object('voided', TRUE);
    ELSE
      RAISE EXCEPTION 'Unknown correction.' USING ERRCODE = '22023';
  END CASE;

  IF p_action IN ('fund_correction', 'designation_correction') THEN
    SELECT pg_catalog.jsonb_agg(
             CASE WHEN line.value ->> 'id' = v_line.id::text THEN
               line.value || pg_catalog.jsonb_build_object(
                 'fund_id', v_line.fund_id,
                 'fund_name', v_label,
                 'missionary_id', v_line.missionary_id,
                 'worker_public_name', CASE WHEN v_line.missionary_id IS NOT NULL THEN v_label END
               )
             ELSE line.value END ORDER BY line.ord)
      INTO v_next_lines
      FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS line(value, ord);
  END IF;
  IF v_next_lines IS NOT NULL THEN
    v_changes := pg_catalog.jsonb_build_object(
      'amount', pg_catalog.jsonb_build_object('from', v_shown, 'to', v_next_shown),
      'lines', pg_catalog.jsonb_build_object('from', v_lines, 'to', v_next_lines),
      'feeCoverCents', v_fee_cents
    );
  END IF;

  RETURN v_changes || pg_catalog.jsonb_build_object(
    'receipt', private.receipt_change(
      v_receipt_reason,
      private.receipt_version_reason(
        p_action,
        v_receipt_reason,
        CASE WHEN p_action = 'refund' THEN v_receipt_total - v_cents END
      )
    )
  );
END
$function$;
REVOKE ALL ON FUNCTION private.posted_change_effect(uuid, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.posted_change_effect(uuid, uuid, text, jsonb) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.preview_posted_gift_change(p_tenant_id uuid, p_gift_id uuid, p_revision integer, p_action text, p_proposal jsonb, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
  caps text[];
  gift record;
  asked record;
  effect jsonb;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select an assignment' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'admin.gifts.manage');
  caps := authz.assignment_capabilities(ctx.assignment_id);

  SELECT g.id, g.currency INTO gift
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = ctx.tenant_id
     AND g.id = p_gift_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gift not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_request_id IS NOT NULL THEN
    SELECT r.action_type, r.payload, r.expected_revision, r.requested_by_profile_id INTO asked
      FROM public.contribution_correction_requests AS r
     WHERE r.tenant_id = ctx.tenant_id
       AND r.id = p_request_id
       AND r.posted_gift_id = p_gift_id
       AND r.status = 'decision_pending';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Change request not found.' USING ERRCODE = 'P0002';
    END IF;
    IF asked.requested_by_profile_id IS DISTINCT FROM ctx.actor_id THEN
      PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.approve_corrections');
    END IF;
    IF asked.expected_revision IS DISTINCT FROM p_revision::text THEN
      RAISE EXCEPTION 'Gift revision changed' USING ERRCODE = '40001';
    END IF;
    p_action := asked.action_type;
    p_proposal := asked.payload;
  ELSE
    IF p_action = 'refund' THEN
      PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.run_refunds');
    ELSIF NOT 'contributions.apply_corrections' = ANY (caps) THEN
      PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.request_corrections');
    END IF;
  END IF;

  IF p_action IS NULL OR pg_catalog.jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid posted action' USING ERRCODE = '22023';
  END IF;
  IF p_revision IS NULL OR p_revision < 0 THEN
    RAISE EXCEPTION 'Review the gift revision.' USING ERRCODE = '22023';
  END IF;
  -- Every writer of a posted gift takes this lock alone, so the answer belongs
  -- to the revision that is checked.
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(p_gift_id::text, 2681));
  IF p_revision IS DISTINCT FROM private.posted_action_revision(ctx.tenant_id, p_gift_id) THEN
    RAISE EXCEPTION 'Gift revision changed' USING ERRCODE = '40001';
  END IF;

  effect := private.posted_change_effect(ctx.tenant_id, p_gift_id, p_action, p_proposal);
  -- The version names exactly what is shown: the change, the revision, and every
  -- name and amount of the effect. It is a plain hash, so anything it covered
  -- but did not show could be worked out from it. Only a refund preview tells
  -- the refunds that wait, under later.
  RETURN effect || pg_catalog.jsonb_build_object(
    'giftId', gift.id,
    'currency', gift.currency,
    'revision', p_revision,
    'action', p_action,
    'version', pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
      pg_catalog.jsonb_build_array(p_gift_id, p_revision, p_action, p_proposal, effect)::text, 'UTF8')), 'hex')
  );
END
$function$;
REVOKE ALL ON FUNCTION tenant_guard.preview_posted_gift_change(uuid, uuid, integer, text, jsonb, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_posted_gift_change(uuid, uuid, integer, text, jsonb, uuid) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.preview_posted_gift_change(p_gift_id uuid, p_revision integer, p_action text, p_proposal jsonb, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.preview_posted_gift_change(authz.request_tenant_id(), p_gift_id, p_revision, p_action, p_proposal, p_request_id)
$function$;
REVOKE ALL ON FUNCTION public.preview_posted_gift_change(uuid, integer, text, jsonb, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_posted_gift_change(uuid, integer, text, jsonb, uuid) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
