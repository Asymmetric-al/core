-- Rollback of 20270268052000_al695_void_order_line_names.sql (AL-695).
-- Offline recovery only. Stop posting, corrections, refunds and disputes
-- before this transaction, and keep them stopped until a forward repair is in
-- place: a line posted meanwhile keeps no name and an entry gets no number.
-- private.write_posted_correction, private.receipt_fact_lines and
-- public.donor_annual_activity return to the definitions in force before, with
-- their owners, marks and grants unchanged, so a void again writes one entry
-- that names no line. The two triggers, their functions and the three checks
-- the forward file added (an entry names its line, has a number, and is
-- negative when it is a void or a write-off) are dropped: the earlier writer
-- does not meet the first two and never writes the kinds of the third.
-- Posted rows are never changed, so
-- posted_gift_lines.posted_name, posted_gift_entries.entry_number, their
-- values, their field policies, the unique index and the wider kind check
-- stay. The forward file then cannot be applied again as it stands.
BEGIN;
SET LOCAL lock_timeout = '5s';

DROP TRIGGER posted_gift_entries_number ON public.posted_gift_entries;
DROP FUNCTION private.number_posted_gift_entry();
DROP TRIGGER posted_gift_lines_name ON public.posted_gift_lines;
DROP FUNCTION private.name_posted_gift_line();
ALTER TABLE public.posted_gift_entries
  DROP CONSTRAINT posted_gift_entries_line_required,
  DROP CONSTRAINT posted_gift_entries_number_required,
  DROP CONSTRAINT posted_gift_entries_void_write_off_negative;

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
  ELSIF delta<>0 THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    VALUES (ctx.tenant_id,p_gift,gift.legal_entity_id,gift.currency,'correction_delta',
      delta,successor::text,ctx.actor_id,ctx.assignment_id,reason);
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
END $function$
;

CREATE OR REPLACE FUNCTION private.receipt_fact_lines(p_tenant_id uuid, p_staged_gift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_alloc RECORD;
  v_worker UUID;
  v_fund_name TEXT;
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
    SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number
  LOOP
    v_worker := private.line_worker_id(p_tenant_id, v_alloc.missionary_id, v_alloc.fund_id);
    v_fund_name := NULL;
    v_fund_kind := NULL;
    v_fund_restriction_class := NULL;
    IF v_alloc.fund_id IS NOT NULL THEN
      SELECT f.name, f.fund_kind, f.restriction_class
        INTO v_fund_name, v_fund_kind, v_fund_restriction_class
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
                 WHEN v_worker IS NOT NULL THEN private.worker_public_name_for(p_tenant_id, v_worker)
                 ELSE v_fund_name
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

CREATE OR REPLACE FUNCTION public.donor_annual_activity(p_year integer)
 RETURNS TABLE(page_number bigint, gift_count bigint, donor_name text, donor_email text, gifts jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH ws(chars) AS (
    VALUES (E' \t\n\r\f\u000b\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff')
  ), matches AS MATERIALIZED (
    SELECT d.id, d.tenant_id,
           coalesce(
             nullif(pg_catalog.btrim(d.name, ws.chars),''),
             nullif(pg_catalog.btrim(p.display_name, ws.chars),''),
             nullif(pg_catalog.btrim(p.full_name, ws.chars),''),
             nullif(pg_catalog.btrim(pg_catalog.concat_ws(' ',nullif(pg_catalog.btrim(p.first_name, ws.chars),''),nullif(pg_catalog.btrim(p.last_name, ws.chars),'')), ws.chars),''),
             nullif(pg_catalog.btrim(p.email, ws.chars),''),
             'Donor'
           ) AS name,
           coalesce(nullif(pg_catalog.btrim(p.email, ws.chars),''), nullif(pg_catalog.btrim(d.email, ws.chars),'')) AS email
      FROM ws
      CROSS JOIN public.account_links a
      JOIN public.profiles p ON p.user_id=a.user_id
      JOIN public.donors d ON (d.tenant_id,d.party_id)=(a.tenant_id,a.party_id)
     WHERE a.user_id=(SELECT auth.uid())
       AND a.tenant_id=(SELECT authz.current_tenant_id())
       AND (SELECT authz.assignment_is('donor'))
       AND p_year BETWEEN 2000 AND extract(year FROM CURRENT_DATE)::integer+1
  ), owner AS (
    SELECT * FROM matches WHERE (SELECT count(*) FROM matches)=1
  ), legacy_rows AS MATERIALIZED (
    SELECT d.id, d.tenant_id, d.gift_date, d.currency, d.amount, d.status, d.refund_amount, d.fund_id, d.missionary_id
      FROM owner o JOIN public.donations d ON (d.tenant_id,d.donor_id)=(o.tenant_id,o.id)
     WHERE d.intake_format='legacy_header'
       AND lower(d.status) IN ('completed','succeeded','success','refunded')
       AND d.gift_date >= pg_catalog.make_date(p_year,1,1) AND d.gift_date < pg_catalog.make_date(p_year+1,1,1)
  ), posted_donations AS MATERIALIZED (
    -- One row: the keys are those gifts a posted gift records. Read once, in
    -- place of a search of the posted gifts for each gift.
    SELECT coalesce(jsonb_object_agg(g.donation_id::text, true),'{}') AS map
      FROM public.posted_gifts g
     WHERE g.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND g.donation_id=ANY(ARRAY(SELECT d.id FROM legacy_rows d))
  ), legacy AS MATERIALIZED (
    SELECT d.id, d.tenant_id, d.gift_date, d.currency, d.amount, d.status, d.refund_amount, d.fund_id, d.missionary_id
      FROM legacy_rows d
     WHERE NOT ((SELECT m.map FROM posted_donations m) ? d.id::text)
  ), posted_rows AS MATERIALIZED (
    SELECT g.id, g.tenant_id, g.donation_id, g.gift_date, g.currency, g.amount, g.recorded_outside_asym, g.posting_kind
      FROM owner o JOIN public.posted_gifts g ON (g.tenant_id,g.donor_id)=(o.tenant_id,o.id)
     WHERE g.gift_date >= pg_catalog.make_date(p_year,1,1) AND g.gift_date < pg_catalog.make_date(p_year+1,1,1)
  ), voided AS MATERIALIZED (
    -- One row: the keys are those posted gifts an imported_void successor
    -- voids.
    SELECT coalesce(jsonb_object_agg(s.posted_gift_id::text, true),'{}') AS map
      FROM public.posted_gift_successors s
     WHERE s.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND s.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted_rows g))
       AND s.action='imported_void'
  ), posted AS MATERIALIZED (
    SELECT g.id, g.tenant_id, g.donation_id, g.gift_date, g.currency, g.amount, g.recorded_outside_asym, g.posting_kind
      FROM posted_rows g
     WHERE NOT ((SELECT v.map FROM voided v) ? g.id::text)
  ), adjustments AS MATERIALIZED (
    -- One row: a map from posted gift id to its net correction delta and
    -- reversed amount (refunds and disputes, net of reinstatements), taken in
    -- one read of the entries.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, jsonb_build_object(
             'correction', x.correction,
             'reversed', x.reversed)),'{}') AS map
      FROM (
        SELECT e.posted_gift_id,
               coalesce(sum(e.amount_delta_cents) FILTER (
                 WHERE e.entry_kind = 'correction_delta'), 0)::bigint AS correction,
               coalesce(-sum(e.amount_delta_cents) FILTER (
                 WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement',
                                        'dispute_reversal','dispute_reinstatement')), 0)::bigint AS reversed
          FROM public.posted_gift_entries e
         WHERE e.tenant_id=(SELECT o.tenant_id FROM owner o)
           AND e.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
         GROUP BY e.posted_gift_id
      ) x
  ), lines AS MATERIALIZED (
    -- The line-target view without its worker column, so the view joins no
    -- fund to each line.
    SELECT l.tenant_id, l.posted_gift_id, l.id, l.line_number, l.fund_id, l.designation
      FROM private.posted_gift_line_targets l
     WHERE l.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND l.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
       AND NOT l.is_fee_cover
  ), line_workers AS MATERIALIZED (
    -- One row: a map from line id to the worker a line names itself. A line
    -- names a worker or a fund, never both (the table's target check).
    SELECT coalesce(jsonb_object_agg(r.id::text, r.missionary_id),'{}') AS map
      FROM public.posted_gift_lines r
     WHERE r.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND r.posted_gift_id=ANY(ARRAY(SELECT g.id FROM posted g))
       AND r.missionary_id IS NOT NULL
  ), fund_rows AS MATERIALIZED (
    SELECT f.id, f.missionary_id, f.name
      FROM public.funds f
     WHERE f.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND f.id=ANY(ARRAY(SELECT x.fund_id FROM legacy x WHERE x.fund_id IS NOT NULL
                          UNION SELECT x.fund_id FROM lines x WHERE x.fund_id IS NOT NULL))
  ), worker_rows AS MATERIALIZED (
    -- Legacy gifts and posted lines name a worker directly only without a
    -- fund. A fund's own worker still enters through fund_rows.
    SELECT m
      FROM public.missionaries m
     WHERE m.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND m.id=ANY(ARRAY(SELECT x.missionary_id FROM legacy x WHERE x.fund_id IS NULL AND x.missionary_id IS NOT NULL
                          UNION SELECT ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid FROM lines x WHERE x.fund_id IS NULL
                          UNION SELECT x.missionary_id FROM fund_rows x WHERE x.missionary_id IS NOT NULL))
  ), publishable AS MATERIALIZED (
    -- One row: a map from party id to whether it may be published.
    SELECT coalesce(jsonb_object_agg(pt.id::text, NOT pt.do_not_publish),'{}') AS map
      FROM public.parties pt
     WHERE pt.tenant_id=(SELECT o.tenant_id FROM owner o)
       AND pt.id=ANY(ARRAY(SELECT (w.m).party_id FROM worker_rows w))
  ), worker_names AS MATERIALIZED (
    -- One row: a map from worker id to public name ('' when it has none) for
    -- each publishable worker the statement names. A worker marked
    -- do-not-publish is absent from the map and its name never runs.
    SELECT coalesce(jsonb_object_agg((w.m).id::text, coalesce(public.worker_public_name(w.m),'')),'{}') AS map
      FROM worker_rows w
     WHERE ((SELECT p.map FROM publishable p) -> (w.m).party_id::text)='true'::jsonb
  ), fund_names AS MATERIALIZED (
    -- One row: a map from fund id to the name a gift to that fund shows and
    -- the fund's worker.
    SELECT coalesce(jsonb_object_agg(f.id::text, jsonb_build_object(
             'name', CASE WHEN f.missionary_id IS NULL THEN f.name
                          ELSE coalesce(nullif((SELECT w.map FROM worker_names w) ->> f.missionary_id::text,''),'Project') END,
             'worker', f.missionary_id)),'{}') AS map
      FROM fund_rows f
  ), line_designations AS MATERIALIZED (
    -- One row: a map from posted gift id to its lines' designations. A line's
    -- worker is the one it names when it has no fund, else its (corrected)
    -- fund's: private.line_worker_id's rule.
    SELECT coalesce(jsonb_object_agg(x.posted_gift_id::text, x.designation),'{}') AS map
      FROM (
        SELECT l.posted_gift_id,
               string_agg(
                 CASE WHEN l.missionary_id IS NULL THEN coalesce(l.designation,nullif((SELECT f.map FROM fund_names f) -> l.fund_id::text ->> 'name',''),'Designated fund')
                      WHEN (SELECT w.map FROM worker_names w) ->> l.missionary_id::text IS NOT NULL THEN coalesce(
                        CASE WHEN l.designation IS NOT NULL THEN
                          nullif(private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation),'') END,
                        nullif((SELECT w.map FROM worker_names w) ->> l.missionary_id::text,''),'Project')
                      ELSE 'Project' END, ', ' ORDER BY l.line_number) AS designation
          FROM (SELECT x.tenant_id, x.posted_gift_id, x.line_number, x.fund_id, x.designation,
                       CASE WHEN x.fund_id IS NULL THEN ((SELECT w.map FROM line_workers w) ->> x.id::text)::uuid
                            ELSE ((SELECT f.map FROM fund_names f) -> x.fund_id::text ->> 'worker')::uuid END AS missionary_id
                  FROM lines x) l
         GROUP BY l.tenant_id, l.posted_gift_id
      ) x
  ), posted_adjusted AS (
    SELECT g.id, g.donation_id, g.gift_date, g.currency, g.recorded_outside_asym, g.posting_kind,
           greatest(0::bigint, g.amount + coalesce(((SELECT a.map FROM adjustments a) -> g.id::text ->> 'correction')::bigint, 0::bigint)) AS gross,
           coalesce(((SELECT a.map FROM adjustments a) -> g.id::text ->> 'reversed')::bigint, 0::bigint) AS reversed
      FROM posted g
  ), activity AS (
    SELECT d.id, d.gift_date::date AS date, upper(d.currency) AS currency,
           d.amount::bigint AS gross,
           CASE WHEN lower(d.status)='refunded' THEN d.amount ELSE coalesce(d.refund_amount,0) END::bigint AS refunded,
           CASE WHEN d.fund_id IS NOT NULL THEN coalesce(nullif((SELECT f.map FROM fund_names f) -> d.fund_id::text ->> 'name',''),'Designated fund')
                WHEN d.missionary_id IS NOT NULL THEN coalesce(nullif((SELECT w.map FROM worker_names w) ->> d.missionary_id::text,''),'Project')
                ELSE 'General fund' END AS designation,
           'legacy'::text AS source
      FROM legacy d
    UNION ALL
    SELECT coalesce(g.donation_id,g.id), g.gift_date, upper(g.currency),
           g.gross,
           least(g.gross, greatest(0::bigint, g.reversed)),
           coalesce((SELECT n.map FROM line_designations n) ->> g.id::text,'General fund'),
           CASE WHEN g.recorded_outside_asym THEN 'previous_system'
                WHEN g.posting_kind='import' THEN 'import' ELSE 'posted' END
      FROM posted_adjusted g
  ), numbered AS (
    SELECT (row_number() OVER (ORDER BY a.date,a.id)-1)/500+1 AS page,
           count(*) OVER () AS total, a.date, a.id, to_jsonb(a) AS gift
      FROM activity a
  ), pages AS (
    SELECT page, max(total) AS total, jsonb_agg(gift ORDER BY date,id) AS items
      FROM numbered GROUP BY page
  )
  SELECT coalesce(p.page,1), coalesce(p.total,0), o.name, o.email, coalesce(p.items,'[]'::jsonb)
    FROM owner o LEFT JOIN pages p ON true ORDER BY p.page;
$function$;

DROP FUNCTION private.posted_line_name(UUID, UUID, UUID);

COMMIT;
