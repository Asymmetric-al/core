-- Rollback of 20270312040000_al695_one_split_rule.sql (AL-695).
-- Restores the three replaced functions with the exact text in force before
-- (20270178010000, 20270120010000 and 20270268052000), with owners, marks and
-- grants unchanged, and drops the five new functions. No row changes, posted
-- cents read the same in both, and the forward file can be applied again.
-- Roll back the application first: its preview route calls the dropped reader.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.historic_designated_balances(p_tenant uuid, p_gift uuid, p_excluded_entries uuid[])
 RETURNS TABLE(line_id uuid, cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE ids uuid[]; original bigint[]; balances bigint[]; weights bigint[]; e record; at_line integer; total bigint; target bigint;
BEGIN
 IF p_excluded_entries IS NULL OR pg_catalog.array_position(p_excluded_entries, NULL) IS NOT NULL THEN
   RAISE EXCEPTION 'Pass an empty array when no entry is excluded, with no null elements.' USING ERRCODE='22004';
 END IF;
 SELECT array_agg(l.id ORDER BY l.line_number),array_agg(l.amount ORDER BY l.line_number) INTO ids,original
 FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND NOT l.is_fee_cover;
 IF ids IS NULL THEN RETURN; END IF;
 balances:=original;
 FOR e IN SELECT events.* FROM (
   SELECT f.posted_gift_line_id,f.amount_delta_cents,f.created_at,f.effective_at,f.id,false AS finish
   FROM public.posted_gift_entries f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift
     AND (f.posted_gift_line_id IS NULL OR f.posted_gift_line_id=ANY(ids))
     AND f.id<>ALL(p_excluded_entries)
   UNION ALL SELECT NULL::uuid,0::bigint,NULL::timestamptz,NULL::timestamptz,NULL::uuid,true
 ) events ORDER BY events.finish,events.created_at,events.effective_at,events.posted_gift_line_id NULLS FIRST,events.id LOOP
   IF e.posted_gift_line_id IS NOT NULL THEN
     at_line:=array_position(ids,e.posted_gift_line_id);
     balances[at_line]:=balances[at_line]+e.amount_delta_cents;
     CONTINUE;
   END IF;
   IF e.finish AND 0<=ALL(balances) THEN EXIT; END IF;
   SELECT greatest(0,sum(b)+e.amount_delta_cents)::bigint,array_agg(greatest(b,0) ORDER BY n)
   INTO target,weights FROM unnest(balances) WITH ORDINALITY t(b,n);
   IF 0=ALL(weights) THEN weights:=original; END IF;
   SELECT sum(w) INTO total FROM unnest(weights) w;
   SELECT array_agg((base+(rank<=extra)::int)::bigint ORDER BY n) INTO balances FROM (
     SELECT s.*,row_number() OVER(ORDER BY remainder DESC,w DESC,n) AS rank,target-sum(base) OVER() AS extra
     FROM (SELECT n,w,div(target::numeric*w,total) AS base,mod(target::numeric*w,total) AS remainder
        FROM unnest(weights) WITH ORDINALITY a(w,n)) s
   ) apportioned;
 END LOOP;
 RETURN QUERY SELECT ids[n],balances[n] FROM generate_subscripts(ids,1) n;
END $function$;

CREATE OR REPLACE FUNCTION private.refund_allocations(p_tenant uuid, p_gift uuid, p_amount bigint, p_named jsonb)
 RETURNS TABLE(line_id uuid, cents bigint)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE available bigint;
BEGIN
 IF p_named IS NOT NULL THEN
   IF pg_catalog.jsonb_typeof(p_named)<>'object' OR p_amount IS DISTINCT FROM
     (SELECT sum(n.value::bigint) FROM pg_catalog.jsonb_each_text(p_named) n)
     OR EXISTS(SELECT 1 FROM pg_catalog.jsonb_each_text(p_named) n LEFT JOIN private.unreserved_refund_lines(p_gift) l
       ON l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.posted_gift_line_id=n.key::uuid
       WHERE l.cents IS NULL OR n.value::bigint NOT BETWEEN 1 AND l.cents) THEN
     RAISE EXCEPTION 'Invalid named refund allocation' USING ERRCODE='22023';
   END IF;
   RETURN QUERY SELECT n.key::uuid,n.value::bigint FROM pg_catalog.jsonb_each_text(p_named) n;
   RETURN;
 END IF;
 SELECT sum(l.cents) INTO available FROM private.unreserved_refund_lines(p_gift) l
   WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift;
 IF p_amount NOT BETWEEN 1 AND COALESCE(available,0) THEN
   RAISE EXCEPTION 'Refund exceeds current gift balance' USING ERRCODE='22023';
 END IF;
 RETURN QUERY WITH shares AS (
   SELECT l.posted_gift_line_id,l.line_number,l.cents AS balance,
     pg_catalog.div(l.cents::numeric*p_amount,available)::bigint AS base,mod(l.cents::numeric*p_amount,available) AS remainder
   FROM private.unreserved_refund_lines(p_gift) l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.cents>0
 ), ranked AS (
   SELECT s.*,row_number() OVER(ORDER BY remainder DESC,balance DESC,line_number) AS rank,
     p_amount-sum(base) OVER() AS extras FROM shares s
 )
 SELECT r.posted_gift_line_id,r.base+(r.rank<=r.extras)::int FROM ranked r WHERE r.base>0 OR r.rank<=r.extras;
END $function$;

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
      SELECT x.id,(x.base+(row_number() OVER(ORDER BY x.rem DESC,x.weight DESC,x.line_number)
        <= next_total-fee_remaining-sum(x.base) OVER())::integer-x.balance)::bigint AS adjustment
      FROM (
        SELECT w.*,pg_catalog.div((next_total-fee_remaining)::numeric*w.weight,sum(w.weight) OVER()) AS base,
           mod((next_total-fee_remaining)::numeric*w.weight,sum(w.weight) OVER()) AS rem
        FROM (SELECT l.id,l.line_number,v.effective_amount_cents AS balance,
           CASE WHEN designated>0 THEN v.effective_amount_cents ELSE l.amount END AS weight
          FROM private.posted_gift_current_lines v JOIN public.posted_gift_lines l ON l.tenant_id=v.tenant_id AND l.id=v.posted_gift_line_id
          WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift) w
      ) x
    ) a WHERE a.adjustment<>0;
  ELSIF p_action='imported_void' THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    SELECT ctx.tenant_id,p_gift,l.id,gift.legal_entity_id,gift.currency,'void',
      -(voided->>l.id::text)::bigint,successor::text||':'||l.id,ctx.actor_id,ctx.assignment_id,reason
      FROM public.posted_gift_lines l
     WHERE l.tenant_id=ctx.tenant_id AND l.posted_gift_id=p_gift AND voided ? l.id::text
     ORDER BY l.line_number;
  END IF;

  IF prior.id IS NOT NULL AND p_action<>'anonymity_correction' AND prior.fact_reason<>'void' THEN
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
      CASE WHEN p_action='imported_void' THEN 'void' ELSE 'correction' END,next_total,
      GREATEST(0::bigint,next_total-(prior.total_amount_cents-prior.tax_deductible_amount_cents)),next_lines);
  END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(ctx.tenant_id,ctx.actor_id,'posted_gift_corrected','posted_gift',p_gift::text,
    pg_catalog.jsonb_build_object('successor_id',successor,'action',p_action,'revision',state.revision+1));
  RETURN successor;
END $function$;

DROP FUNCTION public.preview_posted_gift_split(uuid,integer,text,bigint);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.preview_posted_gift_split(uuid,uuid,integer,text,bigint);
RESET ROLE;
DROP FUNCTION private.amount_correction_split(uuid,uuid,bigint);
DROP FUNCTION private.designated_split(uuid,uuid,bigint);
DROP FUNCTION private.split_by_weight(bigint,bigint[]);

NOTIFY pgrst, 'reload schema';
COMMIT;
