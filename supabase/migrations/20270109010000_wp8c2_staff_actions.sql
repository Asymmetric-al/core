-- Install before enabling staff execution. Keep hosted outbound refunds disabled.
-- Replacing views takes ACCESS EXCLUSIVE on the views and ACCESS SHARE on their inputs.
-- Staff changes serialize on the intake and gift. Worker security rows are locked
-- before the gift advisory lock. No provider call runs in a database transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE OR REPLACE FUNCTION private.posted_receipt_claim_current(p_tenant uuid, p_facts uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.gift_receipt_facts f
     WHERE f.tenant_id=p_tenant AND f.id=p_facts AND f.fact_reason<>'void'
       AND NOT EXISTS (SELECT 1 FROM public.gift_receipt_facts newer
         WHERE newer.tenant_id=f.tenant_id AND newer.posted_gift_id=f.posted_gift_id AND newer.facts_version>f.facts_version)
       AND NOT EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) l
         LEFT JOIN public.funds fund ON fund.tenant_id=f.tenant_id AND fund.id=(l->>'fund_id')::uuid
         CROSS JOIN LATERAL (SELECT COALESCE((l->>'missionary_id')::uuid,fund.missionary_id) AS id) worker
         WHERE worker.id IS NOT NULL AND (l->>'label' IS NULL OR (l->>'label') IS DISTINCT FROM
           private.safe_receipt_designation(f.tenant_id,worker.id,l->>'label')))
  )
$function$;

CREATE OR REPLACE VIEW private.posted_gift_revision_state AS
 SELECT g.tenant_id, g.id AS posted_gift_id, last_change.id AS successor_id, facts.id AS current_facts_id,
        GREATEST(COALESCE(last_change.revision,0), COALESCE(facts.facts_version,1)-1) AS revision,
        COALESCE(visibility.is_anonymous,g.is_anonymous) AS is_anonymous,
        COALESCE(last_change.action='imported_void',false) OR EXISTS(SELECT 1 FROM public.posted_gift_entries e
          WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
          GROUP BY e.posted_gift_id HAVING g.amount+sum(e.amount_delta_cents)<=0) AS is_void
   FROM public.posted_gifts g
   LEFT JOIN LATERAL (SELECT s.id,s.revision,s.action FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id ORDER BY s.revision DESC LIMIT 1) last_change ON true
   LEFT JOIN LATERAL (SELECT s.is_anonymous FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id AND s.action='anonymity_correction'
     ORDER BY s.revision DESC LIMIT 1) visibility ON true
   LEFT JOIN LATERAL (SELECT f.id,f.facts_version,f.fact_reason FROM public.gift_receipt_facts f
     WHERE f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id ORDER BY f.facts_version DESC LIMIT 1) facts ON true;

CREATE OR REPLACE VIEW private.posted_gift_current_lines AS
WITH line_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         e.posted_gift_line_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS line_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NOT NULL
   GROUP BY e.tenant_id, e.posted_gift_id, e.posted_gift_line_id
),
gift_entries AS (
  SELECT e.tenant_id,
         e.posted_gift_id,
         COALESCE(pg_catalog.sum(e.amount_delta_cents), 0)::BIGINT AS gift_delta_cents
    FROM public.posted_gift_entries AS e
   WHERE e.posted_gift_line_id IS NULL
   GROUP BY e.tenant_id, e.posted_gift_id
),
non_fee_lines AS (
  SELECT g.tenant_id,
         g.id AS posted_gift_id,
         l.id AS posted_gift_line_id,
         l.line_number,
         l.designation,
         l.fund_id,
         l.missionary_id,
         g.legal_entity_id,
         g.donor_id,
         g.gift_date,
         g.currency,
         g.recorded_outside_asym,
         GREATEST(0::BIGINT, l.amount + COALESCE(le.line_delta_cents, 0::BIGINT))::BIGINT AS line_after_direct_cents,
         COALESCE(ge.gift_delta_cents, 0::BIGINT) AS gift_delta_cents
    FROM public.posted_gifts AS g
    JOIN private.posted_gift_line_targets AS l
      ON l.tenant_id = g.tenant_id
     AND l.posted_gift_id = g.id
    LEFT JOIN line_entries AS le
      ON le.tenant_id = l.tenant_id
     AND le.posted_gift_id = l.posted_gift_id
     AND le.posted_gift_line_id = l.id
    LEFT JOIN gift_entries AS ge
      ON ge.tenant_id = g.tenant_id
     AND ge.posted_gift_id = g.id
   WHERE NOT l.is_fee_cover
),
weighted AS (
  SELECT n.*,
         pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT AS gift_base_cents,
         GREATEST(
           0::BIGINT,
           pg_catalog.sum(n.line_after_direct_cents) OVER (PARTITION BY n.tenant_id, n.posted_gift_id)::BIGINT + n.gift_delta_cents
         )::BIGINT AS gift_target_cents
    FROM non_fee_lines AS n
),
allocated AS (
  SELECT w.*,
         CASE
           WHEN w.gift_delta_cents = 0 THEN w.line_after_direct_cents
           WHEN w.gift_base_cents <= 0 THEN 0::BIGINT
           ELSE pg_catalog.div(w.gift_target_cents::numeric * w.line_after_direct_cents::numeric,w.gift_base_cents)::bigint
         END AS base_share_cents,
         CASE
           WHEN w.gift_delta_cents = 0 OR w.gift_base_cents <= 0 THEN 0::NUMERIC
           ELSE pg_catalog.mod(
             w.gift_target_cents::NUMERIC * w.line_after_direct_cents::NUMERIC,
             w.gift_base_cents::NUMERIC
           )
         END AS share_remainder
    FROM weighted AS w
),
ranked AS (
  SELECT a.*,
         (a.gift_target_cents - pg_catalog.sum(a.base_share_cents) OVER (PARTITION BY a.tenant_id, a.posted_gift_id))::BIGINT AS leftover_cents,
         pg_catalog.row_number() OVER (
           PARTITION BY a.tenant_id, a.posted_gift_id
           ORDER BY a.share_remainder DESC, a.line_after_direct_cents DESC, a.line_number ASC
         ) AS share_rank
    FROM allocated AS a
)
SELECT r.tenant_id,
       r.posted_gift_id,
       r.fund_id,
       r.missionary_id,
       r.legal_entity_id,
       r.donor_id,
       r.gift_date,
       r.currency,
       CASE
         WHEN state.is_void THEN 0::bigint
         WHEN r.gift_delta_cents = 0 THEN r.line_after_direct_cents
         WHEN r.gift_base_cents <= 0 THEN 0::BIGINT
         WHEN r.share_rank <= r.leftover_cents THEN (r.base_share_cents + 1::BIGINT)::BIGINT
         ELSE r.base_share_cents
       END AS effective_amount_cents,
       r.recorded_outside_asym,
       r.posted_gift_line_id,
       r.line_number,
       CASE WHEN r.missionary_id IS NULL THEN r.designation
            WHEN r.designation IS NOT NULL THEN private.safe_receipt_designation(r.tenant_id,r.missionary_id,r.designation) END AS designation,
       state.is_anonymous,
       state.is_void,
       state.successor_id,
       state.revision
  FROM ranked AS r
  JOIN private.posted_gift_revision_state AS state
    ON state.tenant_id=r.tenant_id AND state.posted_gift_id=r.posted_gift_id;

CREATE OR REPLACE FUNCTION public.line_based_gift_lines(p_tenant_id uuid, p_donation_ids uuid[])
 RETURNS TABLE(donation_id uuid, line_number integer, fund_id uuid, fund_name text, missionary_id uuid, worker_public_name text, is_fee_cover boolean, amount bigint)
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH requested AS (
    SELECT DISTINCT id AS donation_id
      FROM pg_catalog.unnest(COALESCE(p_donation_ids, ARRAY[]::UUID[])) AS u(id)
  ),
  posted_hits AS (
    SELECT g.donation_id, g.id AS posted_gift_id
      FROM public.posted_gifts AS g
      JOIN requested AS r
        ON r.donation_id = g.donation_id
     WHERE g.tenant_id = p_tenant_id
  ),
  staged_hits AS (
    SELECT sg.donation_id, sg.id AS staged_gift_id
      FROM public.staged_gifts AS sg
      JOIN requested AS r
        ON r.donation_id = sg.donation_id
     WHERE sg.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = sg.donation_id
       )
       AND EXISTS (
         SELECT 1
           FROM public.staged_gift_allocations AS sa
          WHERE sa.tenant_id = p_tenant_id
            AND sa.staged_gift_id = sg.id
       )
  ),
  combined AS (
    SELECT ph.donation_id,
           pl.line_number,
           pl.fund_id,
           COALESCE(effective.designation,f.name) AS fund_name,
           pl.missionary_id,
           CASE
             WHEN pl.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, pl.missionary_id)
           END AS worker_public_name,
           pl.is_fee_cover,
           CASE WHEN pl.is_fee_cover AND state.is_void THEN 0::bigint ELSE COALESCE(effective.effective_amount_cents,pl.amount) END AS amount
      FROM posted_hits AS ph
      JOIN private.posted_gift_revision_state state ON state.tenant_id=p_tenant_id AND state.posted_gift_id=ph.posted_gift_id
      JOIN private.posted_gift_line_targets AS pl
        ON pl.tenant_id = p_tenant_id
       AND pl.posted_gift_id = ph.posted_gift_id
      LEFT JOIN private.posted_gift_current_lines AS effective
        ON effective.tenant_id=pl.tenant_id AND effective.posted_gift_id=pl.posted_gift_id AND effective.posted_gift_line_id=pl.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = pl.fund_id

    UNION ALL

    SELECT sh.donation_id,
           COALESCE(
             sa.line_number,
             pg_catalog.row_number() OVER (
               PARTITION BY sh.donation_id
               ORDER BY sa.line_number NULLS LAST, sa.created_at, sa.id
             )::INTEGER
           ) AS line_number,
           sa.fund_id,
           f.name AS fund_name,
           sa.missionary_id,
           CASE
             WHEN sa.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, sa.missionary_id)
           END AS worker_public_name,
           COALESCE(sa.is_fee_cover, f.system_purpose = 'fee_cover', FALSE) AS is_fee_cover,
           sa.amount
      FROM staged_hits AS sh
      JOIN public.staged_gift_allocations AS sa
        ON sa.tenant_id = p_tenant_id
       AND sa.staged_gift_id = sh.staged_gift_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id
       AND f.id = sa.fund_id

    UNION ALL

    SELECT l.donation_id,
           l.line_number,
           l.fund_id,
           f.name AS fund_name,
           l.missionary_id,
           CASE
             WHEN l.missionary_id IS NOT NULL
             THEN private.worker_public_name_for(p_tenant_id, l.missionary_id)
           END AS worker_public_name,
           l.is_fee_cover,
           l.amount
      FROM public.donation_intake_lines AS l
      JOIN requested AS r
        ON r.donation_id = l.donation_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id
       AND f.id = l.fund_id
     WHERE l.tenant_id = p_tenant_id
       AND NOT EXISTS (
         SELECT 1
           FROM posted_hits AS ph
          WHERE ph.donation_id = l.donation_id
       )
       AND NOT EXISTS (
         SELECT 1
           FROM staged_hits AS sh
          WHERE sh.donation_id = l.donation_id
       )
  )
  SELECT c.donation_id,
         c.line_number,
         c.fund_id,
         c.fund_name,
         c.missionary_id,
         c.worker_public_name,
         c.is_fee_cover,
         c.amount
    FROM combined AS c
   ORDER BY c.donation_id, c.line_number;
$function$;

CREATE OR REPLACE FUNCTION private.refund_allocations(p_tenant uuid, p_gift uuid, p_amount bigint, p_named jsonb)
 RETURNS TABLE(line_id uuid, cents bigint)
 LANGUAGE plpgsql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE available bigint;
BEGIN
 IF p_named IS NOT NULL THEN
   IF pg_catalog.jsonb_typeof(p_named)<>'object' OR p_amount IS DISTINCT FROM
     (SELECT sum(n.value::bigint) FROM pg_catalog.jsonb_each_text(p_named) n)
     OR EXISTS(SELECT 1 FROM pg_catalog.jsonb_each_text(p_named) n LEFT JOIN private.refundable_gift_lines(p_gift) l
       ON l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.posted_gift_line_id=n.key::uuid
       WHERE l.cents IS NULL OR n.value::bigint NOT BETWEEN 1 AND l.cents) THEN
     RAISE EXCEPTION 'Invalid named refund allocation' USING ERRCODE='22023';
   END IF;
   RETURN QUERY SELECT n.key::uuid,n.value::bigint FROM pg_catalog.jsonb_each_text(p_named) n;
   RETURN;
 END IF;
 SELECT sum(l.cents) INTO available FROM private.refundable_gift_lines(p_gift) l
   WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift;
 IF p_amount NOT BETWEEN 1 AND COALESCE(available,0) THEN
   RAISE EXCEPTION 'Refund exceeds current gift balance' USING ERRCODE='22023';
 END IF;
 RETURN QUERY WITH shares AS (
   SELECT l.posted_gift_line_id,l.line_number,l.cents AS balance,
     pg_catalog.div(l.cents::numeric*p_amount,available)::bigint AS base,mod(l.cents::numeric*p_amount,available) AS remainder
   FROM private.refundable_gift_lines(p_gift) l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.cents>0
 ), ranked AS (
   SELECT s.*,row_number() OVER(ORDER BY remainder DESC,balance DESC,line_number) AS rank,
     p_amount-sum(base) OVER() AS extras FROM shares s
 )
 SELECT r.posted_gift_line_id,r.base+(r.rank<=r.extras)::int FROM ranked r WHERE r.base>0 OR r.rank<=r.extras;
END $function$;

CREATE OR REPLACE FUNCTION private.append_posted_gift_successor(p_gift uuid, p_revision integer, p_command uuid, p_action text, p_proposal jsonb, p_reason text, p_confirmed boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
  gift public.posted_gifts%ROWTYPE;
  state private.posted_gift_revision_state%ROWTYPE;
  prior public.gift_receipt_facts%ROWTYPE;
  replay public.posted_gift_successors%ROWTYPE;
  line private.posted_gift_current_lines%ROWTYPE;
  target public.funds%ROWTYPE;
  successor uuid;
  digest bytea;
  reason text;
  designated bigint;
  delta bigint := 0;
  label text;
  anonymous boolean;
  next_lines jsonb;
  next_total bigint;
BEGIN
  IF authz.request_tenant_id() IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select a staff assignment.' USING ERRCODE='42501';
  END IF;
  ctx := tenant_guard.begin_human_command(authz.request_tenant_id(),'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.apply_corrections');
  reason := private.confirm_contribution_change(p_reason,p_confirmed);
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
  IF p_revision<>state.revision THEN RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001'; END IF;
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
      IF next_total<=gift.fee_cover_amount_cents OR designated=0 THEN
        RAISE EXCEPTION 'A correction needs positive designated money.' USING ERRCODE='22023';
      END IF;
      delta := next_total-gift.fee_cover_amount_cents-designated;
    WHEN 'fund_correction' THEN
      IF (p_proposal - ARRAY['fundId','lineId']='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'fundId')='string') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid fund transfer.' USING ERRCODE='22023';
      END IF;
      SELECT f.* INTO target FROM public.funds f WHERE f.tenant_id=ctx.tenant_id AND f.id=(p_proposal->>'fundId')::uuid
       AND f.legal_entity_id=gift.legal_entity_id AND f.currency=gift.currency AND f.is_active AND NOT f.is_reserved_fee_cover FOR SHARE;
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
END $function$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.request_contribution_change(p_tenant_id uuid, p_gift_id uuid, p_action text, p_proposal jsonb, p_reason text, p_confirmed boolean, p_key uuid, p_direct boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_gift record;
  v_required boolean;
  v_lines uuid[];
  v_req record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'contributions.request_corrections');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.request_corrections');
  IF p_action='refund' THEN PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.run_refunds'); END IF;
  IF p_direct IS TRUE AND p_action IS DISTINCT FROM 'refund' THEN
    PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.apply_corrections');
  END IF;
  v_reason := private.confirm_contribution_change(p_reason,p_confirmed);
  SELECT g.id,g.legal_entity_id,g.posting_kind,g.currency INTO v_gift FROM public.posted_gifts g
    WHERE g.tenant_id=v_ctx.tenant_id AND g.id=p_gift_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  IF p_key IS NULL OR p_direct IS NULL OR pg_catalog.jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid change request.' USING ERRCODE='22023';
  END IF;
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN
    p_proposal := pg_catalog.jsonb_set(p_proposal,'{designation}',
      pg_catalog.to_jsonb(pg_catalog.btrim(p_proposal->>'designation',E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF')));
  END IF;
  IF NOT p_direct THEN
    SELECT r.id,r.status,r.posted_gift_id,r.action_type,r.payload,r.reason INTO v_req
      FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id
        AND r.requester_assignment_id=v_ctx.assignment_id AND r.request_command_id=p_key;
    IF FOUND THEN
      IF p_action IN ('fund_correction','designation_correction') AND NOT p_proposal?'lineId' AND v_req.payload?'lineId' THEN
        p_proposal:=pg_catalog.jsonb_set(p_proposal,'{lineId}',v_req.payload->'lineId');
      END IF;
      IF (v_req.posted_gift_id,v_req.action_type,v_req.payload,v_req.reason) IS DISTINCT FROM
         (p_gift_id,p_action,p_proposal,v_reason) THEN
        RAISE EXCEPTION 'Request key already belongs to another proposal.' USING ERRCODE='23505';
      END IF;
      RETURN pg_catalog.jsonb_build_object('id',v_req.id,'status',pg_catalog.substr(v_req.status,10));
    END IF;
  END IF;
  IF p_action IN ('fund_correction','designation_correction') THEN
    SELECT pg_catalog.array_agg(selected.id) INTO v_lines FROM (
      SELECT l.id FROM public.posted_gift_lines l WHERE l.tenant_id=v_ctx.tenant_id AND l.posted_gift_id=p_gift_id
        AND NOT l.is_fee_cover AND (NOT p_proposal?'lineId' OR l.id::text=p_proposal->>'lineId') LIMIT 2
    ) selected;
    IF pg_catalog.cardinality(v_lines) IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'Select a non-fee allocation of this gift.' USING ERRCODE='22023'; END IF;
    p_proposal:=pg_catalog.jsonb_set(p_proposal,'{lineId}',pg_catalog.to_jsonb(v_lines[1]));
  END IF;
  IF (CASE
      WHEN p_action IN ('amount_correction','refund') THEN
        p_proposal - 'amountCents' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number'
        AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$'
        AND (p_action <> 'refund' OR v_gift.posting_kind='online_intake')
      WHEN p_action='fund_correction' THEN
        p_proposal - ARRAY['fundId','lineId'] = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'fundId')='string'
        AND EXISTS (SELECT 1 FROM public.funds f WHERE f.tenant_id=v_ctx.tenant_id
                    AND f.legal_entity_id=v_gift.legal_entity_id AND f.is_active AND NOT f.is_reserved_fee_cover AND f.currency=v_gift.currency AND f.id::text=p_proposal->>'fundId' AND f.public_visibility<>'hidden')
      WHEN p_action='designation_correction' THEN
        p_proposal - ARRAY['designation','lineId'] = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string'
        AND pg_catalog.char_length(p_proposal->>'designation') BETWEEN 1 AND 200
      WHEN p_action='anonymity_correction' THEN
        p_proposal - 'anonymous' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'anonymous')='boolean'
      WHEN p_action='imported_void' THEN
        p_proposal='{}'::jsonb AND v_gift.posting_kind='import'
      ELSE false END) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid proposed change for this gift.' USING ERRCODE='22023';
  END IF;

  IF p_direct THEN
    SELECT p_action=ANY(p.stronger_approval_categories) OR
      (p.ownership_mode='separation_of_duties' AND NOT p_action=ANY(p.suppressed_gates))
      INTO v_required FROM public.contribution_approval_policies p WHERE p.tenant_id=v_ctx.tenant_id FOR SHARE;
    RETURN pg_catalog.jsonb_build_object('status',CASE WHEN COALESCE(v_required,true) THEN 'approval_required' ELSE 'execution_unavailable' END);
  END IF;

  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,requester_assignment_id,
    request_command_id,requested_by_profile_id,action_type,payload,reason,status,source_surface)
  VALUES (v_ctx.tenant_id,v_gift.id,v_ctx.assignment_id,p_key,v_ctx.actor_id,p_action,p_proposal,v_reason,'decision_pending','api')
  ON CONFLICT (tenant_id,requester_assignment_id,request_command_id) WHERE posted_gift_id IS NOT NULL DO NOTHING;

  SELECT r.id,r.status,r.posted_gift_id,r.action_type,r.payload,r.reason INTO STRICT v_req
    FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id
      AND r.requester_assignment_id=v_ctx.assignment_id AND r.request_command_id=p_key;
  IF (v_req.posted_gift_id,v_req.action_type,v_req.payload,v_req.reason) IS DISTINCT FROM
     (p_gift_id,p_action,p_proposal,v_reason) THEN
    RAISE EXCEPTION 'Request key already belongs to another proposal.' USING ERRCODE='23505';
  END IF;
  RETURN pg_catalog.jsonb_build_object('id',v_req.id,'status',pg_catalog.substr(v_req.status,10));
END $function$;
CREATE OR REPLACE FUNCTION tenant_guard.decide_contribution_change_request(p_tenant_id uuid, p_request_id uuid, p_decision text, p_reason text, p_confirmed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_asker tenant_guard.command_context;
  v_reason text;
  v_req record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'contributions.approve_corrections');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.approve_corrections');
  v_reason := private.confirm_contribution_change(p_reason,p_confirmed);
  IF (p_decision IN ('approve','reject')) IS NOT TRUE THEN RAISE EXCEPTION 'Invalid decision.' USING ERRCODE='22023'; END IF;
  SELECT r.id,r.status,r.action_type,r.requested_by_profile_id,r.requester_assignment_id INTO v_req
    FROM public.contribution_correction_requests r
   WHERE r.tenant_id=v_ctx.tenant_id AND r.id=p_request_id AND r.posted_gift_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Change request not found.' USING ERRCODE='P0002'; END IF;
  IF v_req.requested_by_profile_id=v_ctx.actor_id THEN
    RAISE EXCEPTION 'Another person must decide this request.' USING ERRCODE='42501';
  END IF;
  IF (v_req.status='decision_approved' AND p_decision='reject') OR (v_req.status='decision_refused' AND p_decision='approve') THEN
    RAISE EXCEPTION 'A different decision has already been recorded.' USING ERRCODE='40001';
  END IF;
  IF v_req.status='decision_pending' THEN
    IF p_decision='approve' THEN
      v_asker := v_ctx;
      v_asker.actor_id := v_req.requested_by_profile_id;
      v_asker.assignment_id := v_req.requester_assignment_id;
      PERFORM tenant_guard.lock_live_assignment(v_asker,'contributions.request_corrections');
      IF v_req.action_type='refund' THEN PERFORM tenant_guard.lock_live_assignment(v_asker,'contributions.run_refunds'); END IF;
    END IF;
    v_req.status := CASE p_decision WHEN 'approve' THEN 'decision_approved' ELSE 'decision_refused' END;
    UPDATE public.contribution_correction_requests SET status=v_req.status, decided_by_profile_id=v_ctx.actor_id,
      decision_reason=v_reason,decided_at=pg_catalog.now(),updated_at=pg_catalog.now() WHERE tenant_id=v_ctx.tenant_id AND id=v_req.id;
  END IF;
  RETURN pg_catalog.jsonb_build_object('id',v_req.id,'status',pg_catalog.substr(v_req.status,10));
END $function$;
CREATE OR REPLACE FUNCTION tenant_guard.run_local_giving_reconciliation(p_tenant_id uuid, p_after uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_keys uuid[];
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.gifts.manage');

  IF p_after IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based' AND d.id = p_after
  ) THEN
    RAISE EXCEPTION 'Reconciliation cursor not found.' USING ERRCODE = 'P0002';
  END IF;

  -- The extra key signals another page. Only the first fifty reach the evidence query.
  v_keys := ARRAY(
    SELECT d.id FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based'
       AND d.id >= COALESCE(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
       AND (p_after IS NULL OR d.id > p_after)
     ORDER BY d.id LIMIT 51
  );

  SELECT pg_catalog.jsonb_build_object(
    'runId', NULL,
    'status', CASE WHEN count(paid.reason) = 0 THEN 'succeeded' ELSE 'failed' END,
    'nextCursor', CASE WHEN cardinality(v_keys) = 51 THEN v_keys[50] END,
    'checkedCounts', pg_catalog.jsonb_build_object(
      'intakes', least(cardinality(v_keys), 50), 'paid', count(*),
      'staged', count(paid.stage_id), 'posted', count(paid.posted_id)),
    'findings', COALESCE(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('donationId', paid.id, 'reason', paid.reason) ORDER BY paid.id
    ) FILTER (WHERE paid.reason IS NOT NULL), '[]'::jsonb)
  ) INTO v_result
  FROM (
    SELECT p.id, s.id AS stage_id, g.id AS posted_id,
           CASE WHEN s.id IS NULL THEN 'paid_not_staged'
                WHEN s.status = 'posted' AND g.id IS NULL THEN 'posted_stage_without_posted_gift'
                WHEN g.id IS NOT NULL AND (g.staged_gift_id IS DISTINCT FROM s.id OR s.status <> 'posted')
                  THEN 'posted_gift_stage_mismatch'
           END AS reason
      FROM public.donations AS p
      LEFT JOIN public.staged_gifts AS s
        ON s.tenant_id = p.tenant_id AND s.donation_id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = p.tenant_id AND g.donation_id = p.id
     WHERE p.tenant_id = v_ctx.tenant_id AND p.id = ANY(v_keys[1:50])
       AND (EXISTS (
         SELECT 1 FROM public.payment_observations AS o
          WHERE o.tenant_id = p.tenant_id AND o.donation_id = p.id AND o.effect_kind = 'succeeded'
            AND o.provider_account_ref = p.provider_account_ref AND o.livemode = p.livemode
            AND o.payment_object_id = p.stripe_payment_intent_id
       ) OR EXISTS (
         -- These matched successes leave a case before the applier writes an observation.
         SELECT 1 FROM public.payment_event_cases AS c
         JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.event_id
          WHERE c.tenant_id = p.tenant_id AND c.donation_id = p.id
            AND c.kind IN ('paid_after_abandon','paid_while_parked')
            AND (p.stripe_payment_intent_id IS NULL OR c.payment_object_id = p.stripe_payment_intent_id)
            AND e.provider_account_id = p.provider_account_ref AND e.livemode = p.livemode
            AND e.event_type = 'payment_intent.succeeded'
       ) OR EXISTS (
         SELECT 1 FROM public.payment_repair_cases c
         JOIN public.donation_saga_outbox op ON op.tenant_id=c.tenant_id AND op.id=c.operation_id AND op.donation_id=c.donation_id
         JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.provider_account_id=op.provider_account_ref AND e.livemode=op.livemode
          WHERE c.tenant_id=p.tenant_id AND c.donation_id=p.id AND c.resolved_at IS NULL AND op.kind='provider_request' AND op.request_kind='create_payment'
            AND op.provider_account_ref=p.provider_account_ref AND op.livemode=p.livemode AND e.event_type='payment_intent.succeeded'
            AND e.processing_status='processed' AND e.processing_outcome->>'outcome'='case_evidence' AND e.processing_outcome->>'effect'='succeeded'
            AND e.processing_outcome->>'case_id'=c.id::text AND e.processing_outcome->>'donation_id'=p.id::text
            AND e.processing_outcome->>'payment_object_id'=e.raw_payload#>>'{data,object,id}'
            AND (p.stripe_payment_intent_id IS NULL OR p.stripe_payment_intent_id=e.processing_outcome->>'payment_object_id')
            AND private.parked_payment_proof(c.tenant_id,e.id,p.provider_account_ref,p.livemode) IS NOT NULL
            AND e.raw_payload#>'{data,object,amount_received}'=pg_catalog.to_jsonb(p.amount)
            AND e.raw_payload#>>'{data,object,currency}'=p.currency
       ))
  ) AS paid;
  RETURN v_result;
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst,'reload schema';
COMMIT;
