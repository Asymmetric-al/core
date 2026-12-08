-- Install before enabling staff execution. Keep hosted outbound refunds disabled.
-- Replacing views takes ACCESS EXCLUSIVE on the views and ACCESS SHARE on their inputs.
-- Staff changes serialize on the intake and gift. Worker security rows are locked
-- before the gift advisory lock. No provider call runs in a database transaction.
-- Outbox checks, the generated checkout amount, and its unique index take ACCESS EXCLUSIVE
-- on donation_saga_outbox. FK validation takes SHARE UPDATE EXCLUSIVE on that table
-- and ROW SHARE on donations. Foreign keys on new private tables take SHARE ROW
-- EXCLUSIVE on tenants, posted_gifts and donation_saga_outbox. Reissue uses ROW EXCLUSIVE
-- on contribution_correction_requests to pin pending revisions and unambiguous lines.
-- Replacing the repair-case resolution checks takes ACCESS EXCLUSIVE on payment_repair_cases.
-- Staff changes lock the policy, worker Parties, binding, intake, gift and operation as applicable.
-- Reviewed refund revisions are checked after the intake and gift locks, including approvals.
-- Unposted refund claims hold unidentified cash and reserve conflicting evidence at its larger amount.
-- Updating refund membership requeues only snapshot reviews for the same intake and provider binding.
-- Down closes direct execution and enqueue while preserving the worker, reservations, ledger and receipts.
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
        (COALESCE(last_change.staff_changes,0) + ledger.financial_changes + COALESCE(facts.label_changes,0))::integer AS revision,
        COALESCE(visibility.is_anonymous,g.is_anonymous) AS is_anonymous,
        COALESCE(last_change.action='imported_void',false) OR COALESCE(g.amount+ledger.delta<=0,false) AS is_void
   FROM public.posted_gifts g
   CROSS JOIN LATERAL (
     SELECT sum(e.amount_delta_cents) AS delta,
            count(DISTINCT (e.entry_kind,split_part(e.source_key,'/',1))) FILTER (
              WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')
            ) AS financial_changes
       FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
   ) ledger
   LEFT JOIN LATERAL (SELECT s.id,s.action,count(*) OVER () AS staff_changes FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id ORDER BY s.revision DESC LIMIT 1) last_change ON true
   LEFT JOIN LATERAL (SELECT s.is_anonymous FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id AND s.action='anonymity_correction'
     ORDER BY s.revision DESC LIMIT 1) visibility ON true
   LEFT JOIN LATERAL (SELECT f.id,count(*) FILTER (WHERE f.fact_reason='worker_restricted') OVER () AS label_changes FROM public.gift_receipt_facts f
     WHERE f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id ORDER BY f.facts_version DESC LIMIT 1) facts ON true;

-- Only pre-rollout gift-level entries need replay. New corrections persist an
-- exact delta per allocation. A later named refund cannot move an earlier cent.
CREATE OR REPLACE FUNCTION private.historic_designated_balances(p_tenant uuid,p_gift uuid)
RETURNS TABLE(line_id uuid,cents bigint) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE ids uuid[]; original bigint[]; balances bigint[]; weights bigint[]; e record; at_line integer; total bigint; target bigint;
BEGIN
 SELECT array_agg(l.id ORDER BY l.line_number),array_agg(l.amount ORDER BY l.line_number) INTO ids,original
 FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND NOT l.is_fee_cover;
 IF ids IS NULL THEN RETURN; END IF;
 balances:=original;
 FOR e IN SELECT events.* FROM (
   SELECT f.posted_gift_line_id,f.amount_delta_cents,f.created_at,f.effective_at,f.id,false AS finish
   FROM public.posted_gift_entries f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift
     AND (f.posted_gift_line_id IS NULL OR f.posted_gift_line_id=ANY(ids))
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
END $$;
REVOKE ALL ON FUNCTION private.historic_designated_balances(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE OR REPLACE VIEW private.posted_gift_current_lines AS
WITH direct AS (
 SELECT e.tenant_id,e.posted_gift_id,e.posted_gift_line_id,sum(e.amount_delta_cents) AS change
 FROM public.posted_gift_entries e WHERE e.posted_gift_line_id IS NOT NULL GROUP BY e.tenant_id,e.posted_gift_id,e.posted_gift_line_id
), historical AS (
 SELECT e.tenant_id,e.posted_gift_id FROM public.posted_gift_entries e WHERE e.posted_gift_line_id IS NULL GROUP BY e.tenant_id,e.posted_gift_id
), replay AS (
 SELECT h.tenant_id,h.posted_gift_id,b.line_id,b.cents FROM historical h CROSS JOIN LATERAL private.historic_designated_balances(h.tenant_id,h.posted_gift_id) b
)
-- The line ID is unique. Keep its projection below caller joins while allowing
-- tenant and donor filters to reach the underlying tables.
SELECT DISTINCT g.tenant_id,g.id AS posted_gift_id,l.fund_id,l.missionary_id,g.legal_entity_id,g.donor_id,g.gift_date,g.currency,
 CASE WHEN st.is_void THEN 0::bigint ELSE coalesce(r.cents,greatest(0,l.amount+coalesce(d.change,0))::bigint) END AS effective_amount_cents,
 g.recorded_outside_asym,l.id AS posted_gift_line_id,l.line_number,
 CASE WHEN l.missionary_id IS NULL THEN l.designation WHEN l.designation IS NOT NULL THEN private.safe_receipt_designation(l.tenant_id,l.missionary_id,l.designation) END AS designation,
 st.is_anonymous,st.is_void,st.successor_id,st.revision
 FROM public.posted_gifts g JOIN private.posted_gift_line_targets l ON l.tenant_id=g.tenant_id AND l.posted_gift_id=g.id AND NOT l.is_fee_cover
 JOIN LATERAL (
   SELECT rs.is_anonymous, rs.is_void, rs.successor_id, rs.revision
     FROM private.posted_gift_revision_state rs
    WHERE rs.tenant_id=g.tenant_id AND rs.posted_gift_id=g.id
    LIMIT 1
 ) st ON true
 LEFT JOIN direct d ON d.tenant_id=l.tenant_id AND d.posted_gift_id=l.posted_gift_id AND d.posted_gift_line_id=l.id
 LEFT JOIN replay r ON r.tenant_id=l.tenant_id AND r.posted_gift_id=l.posted_gift_id AND r.line_id=l.id;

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
           CASE WHEN state.is_void THEN 0::bigint WHEN pl.is_fee_cover THEN
           greatest(0,pl.amount+coalesce((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e WHERE e.tenant_id=pl.tenant_id AND e.posted_gift_line_id=pl.id),0))::bigint
           ELSE effective.effective_amount_cents END AS amount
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

CREATE OR REPLACE FUNCTION private.append_posted_gift_successor(p_gift uuid, p_revision integer, p_command uuid, p_action text, p_proposal jsonb, p_reason text, p_confirmed boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE ctx tenant_guard.command_context; reason text;
BEGIN
  IF authz.request_tenant_id() IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select a staff assignment.' USING ERRCODE='42501';
  END IF;
  ctx := tenant_guard.begin_human_command(authz.request_tenant_id(),'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.apply_corrections');
  reason := private.confirm_contribution_change(p_reason,p_confirmed);
  RETURN private.write_posted_correction(ctx,p_gift,p_revision,p_command,p_action,p_proposal,reason);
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
  IF p_action IN ('amount_correction','refund') AND (
       pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number'
       AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$'
     ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid amount in cents.' USING ERRCODE='22023';
  END IF;
  IF (CASE
      WHEN p_action IN ('amount_correction','refund') THEN
        (p_proposal - 'amountCents' = '{}'::jsonb OR (p_action='refund' AND p_proposal-ARRAY['amountCents','lines']='{}'::jsonb AND private.valid_refund_lines(v_ctx.tenant_id,p_gift_id,(p_proposal->>'amountCents')::bigint,p_proposal->'lines')))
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
    request_command_id,requested_by_profile_id,action_type,payload,reason,status,source_surface,expected_revision)
  VALUES (v_ctx.tenant_id,v_gift.id,v_ctx.assignment_id,p_key,v_ctx.actor_id,p_action,p_proposal,v_reason,'decision_pending','api',private.posted_action_revision(v_ctx.tenant_id,p_gift_id)::text)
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
  SELECT r.id,r.status,r.action_type,r.requested_by_profile_id,r.requester_assignment_id,r.posted_gift_id,r.expected_revision,r.payload,r.reason INTO v_req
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
      IF v_req.action_type='refund' THEN
        PERFORM tenant_guard.lock_live_assignment(v_asker,'contributions.run_refunds');
        PERFORM private.reserve_posted_refund(v_ctx,v_req.posted_gift_id,(v_req.payload->>'amountCents')::bigint,v_req.payload->'lines',v_req.id,v_req.reason,COALESCE(v_req.expected_revision::integer,-1));
      ELSE
        PERFORM private.write_posted_correction(v_ctx,v_req.posted_gift_id,v_req.expected_revision::integer,v_req.id,v_req.action_type,v_req.payload,v_req.reason);
      END IF;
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
            AND NOT EXISTS (SELECT 1 FROM public.parked_provider_resolutions r
              WHERE r.tenant_id=p.tenant_id AND r.source_donation_id=p.id AND r.source_donation_id<>r.donation_id
                AND r.outcome='adopted' AND r.provider_account_ref=e.provider_account_id AND r.livemode=e.livemode
                AND r.payment_object_id=c.payment_object_id)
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
-- Create/cancel retain their original amount FK. Refunds carry their own amount
-- under the sealed intake/account FK and the original currency and PaymentIntent.
ALTER TABLE public.donation_saga_outbox ADD COLUMN IF NOT EXISTS checkout_amount bigint
 GENERATED ALWAYS AS (CASE WHEN request_kind IS DISTINCT FROM 'refund' THEN amount END) STORED;
ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_intake_amount_fk,
 ADD CONSTRAINT donation_saga_outbox_intake_amount_fk FOREIGN KEY(tenant_id,donation_id,provider_account_ref,livemode,checkout_amount,currency)
 REFERENCES public.donations(tenant_id,id,provider_account_ref,livemode,amount,currency) NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_intake_amount_fk;
DROP INDEX public.donation_saga_outbox_one_request_per_intake;
CREATE UNIQUE INDEX donation_saga_outbox_one_request_per_intake ON public.donation_saga_outbox(tenant_id,donation_id,request_kind)
 WHERE kind='provider_request' AND request_kind IN ('create_payment','cancel_payment');
ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_request_check, ADD CONSTRAINT donation_saga_outbox_request_check CHECK (((kind <> 'provider_request'::text) OR (((request_kind = ANY (ARRAY['create_payment'::text, 'cancel_payment'::text,'refund'::text])) AND (provider_account_ref ~ '^acct_[A-Za-z0-9]+$'::text) AND (livemode IS NOT NULL) AND (amount > 0) AND (currency ~ '^[a-z]{3}$'::text) AND (request_params IS NOT NULL) AND (request_digest IS NOT NULL) AND (request_digest = encode(sha256(convert_to((request_params)::text, 'UTF8'::name)), 'hex'::text)) AND (idempotency_key = ((('gift:'::text || (donation_id)::text) || ':'::text) || request_kind || CASE WHEN request_kind='refund' THEN ':'||id::text ELSE '' END)) AND (processor_lock_id IS NULL) AND (processor_locked_at IS NULL) AND (fund_id IS NULL) AND (missionary_id IS NULL)) IS TRUE))) NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_request_check;
ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_object_check, ADD CONSTRAINT donation_saga_outbox_object_check CHECK (((kind <> 'provider_request'::text) OR ((((provider_object_id IS NOT NULL) = (status = ANY (ARRAY['linked'::text, 'adopted'::text]))) AND ((provider_object_id IS NULL) OR (provider_object_id ~ (CASE WHEN request_kind='refund' THEN '^re_[A-Za-z0-9]+$' ELSE '^pi_[A-Za-z0-9]+$' END)))) IS TRUE))) NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_object_check;
ALTER TABLE public.donation_saga_outbox DROP CONSTRAINT donation_saga_outbox_request_params_check, ADD CONSTRAINT donation_saga_outbox_request_params_check CHECK (((kind <> 'provider_request'::text) OR (
CASE request_kind
 WHEN 'refund' THEN request_params=jsonb_build_object(
   'payment_intent',request_params->>'payment_intent','amount',amount,
   'metadata',jsonb_build_object('asym_operation',id,'asym_intake',donation_id))
   AND request_params->>'payment_intent' ~ '^pi_[A-Za-z0-9]+$'
    WHEN 'cancel_payment'::text THEN ((jsonb_typeof(request_params) = 'object'::text) AND ((request_params - ARRAY['payment_intent'::text, 'cancellation_reason'::text]) = '{}'::jsonb) AND (jsonb_typeof((request_params -> 'payment_intent'::text)) = 'string'::text) AND ((request_params ->> 'payment_intent'::text) ~ '^pi_[A-Za-z0-9]+$'::text) AND (jsonb_typeof((request_params -> 'cancellation_reason'::text)) = 'string'::text) AND ((request_params ->> 'cancellation_reason'::text) = 'abandoned'::text))
    WHEN 'create_payment'::text THEN ((jsonb_typeof(request_params) = 'object'::text) AND ((request_params - ARRAY['amount'::text, 'currency'::text, 'metadata'::text, 'payment_method_types'::text, 'automatic_payment_methods'::text]) = '{}'::jsonb) AND (jsonb_typeof((request_params -> 'amount'::text)) = 'number'::text) AND (((request_params -> 'amount'::text))::text = (amount)::text) AND (jsonb_typeof((request_params -> 'currency'::text)) = 'string'::text) AND ((request_params ->> 'currency'::text) = currency) AND (jsonb_typeof((request_params -> 'metadata'::text)) = 'object'::text) AND (((request_params -> 'metadata'::text) - ARRAY['asym_operation'::text, 'asym_intake'::text, 'gift_amount_cents'::text, 'cover_fees'::text, 'payment_method'::text, 'cover_amount_cents'::text, 'estimated_fee_cents'::text]) = '{}'::jsonb) AND (jsonb_typeof(((request_params -> 'metadata'::text) -> 'asym_operation'::text)) = 'string'::text) AND (((request_params -> 'metadata'::text) ->> 'asym_operation'::text) = (id)::text) AND (jsonb_typeof(((request_params -> 'metadata'::text) -> 'asym_intake'::text)) = 'string'::text) AND (((request_params -> 'metadata'::text) ->> 'asym_intake'::text) = (donation_id)::text) AND (COALESCE(jsonb_typeof(((request_params -> 'metadata'::text) -> 'gift_amount_cents'::text)), 'string'::text) = 'string'::text) AND (COALESCE(jsonb_typeof(((request_params -> 'metadata'::text) -> 'cover_fees'::text)), 'string'::text) = 'string'::text) AND (COALESCE(jsonb_typeof(((request_params -> 'metadata'::text) -> 'payment_method'::text)), 'string'::text) = 'string'::text) AND (COALESCE(jsonb_typeof(((request_params -> 'metadata'::text) -> 'cover_amount_cents'::text)), 'string'::text) = 'string'::text) AND (COALESCE(jsonb_typeof(((request_params -> 'metadata'::text) -> 'estimated_fee_cents'::text)), 'string'::text) = 'string'::text) AND ((NOT ((request_params -> 'metadata'::text) ? 'gift_amount_cents'::text)) OR ((((request_params -> 'metadata'::text) ->> 'gift_amount_cents'::text) ~ '^(0|[1-9][0-9]*)$'::text) AND (((request_params -> 'metadata'::text) ->> 'gift_amount_cents'::text) <> '0'::text))) AND ((NOT ((request_params -> 'metadata'::text) ? 'cover_amount_cents'::text)) OR (((request_params -> 'metadata'::text) ->> 'cover_amount_cents'::text) ~ '^(0|[1-9][0-9]*)$'::text)) AND ((NOT ((request_params -> 'metadata'::text) ? 'estimated_fee_cents'::text)) OR (((request_params -> 'metadata'::text) ->> 'estimated_fee_cents'::text) ~ '^(0|[1-9][0-9]*)$'::text)) AND ((NOT ((request_params -> 'metadata'::text) ? 'cover_fees'::text)) OR (((request_params -> 'metadata'::text) ->> 'cover_fees'::text) = ANY (ARRAY['true'::text, 'false'::text]))) AND ((NOT ((request_params -> 'metadata'::text) ? 'payment_method'::text)) OR (((request_params -> 'metadata'::text) ->> 'payment_method'::text) = ANY (ARRAY['card'::text, 'ach'::text, 'wallet'::text]))) AND ((request_params ? 'payment_method_types'::text) <> (request_params ? 'automatic_payment_methods'::text)) AND ((request_params ? 'payment_method_types'::text) = ((request_params -> 'metadata'::text) ? 'payment_method'::text)) AND ((NOT (request_params ? 'payment_method_types'::text)) OR ((request_params -> 'payment_method_types'::text) =
    CASE ((request_params -> 'metadata'::text) ->> 'payment_method'::text)
        WHEN 'ach'::text THEN '["us_bank_account"]'::jsonb
        ELSE '["card"]'::jsonb
    END)) AND ((NOT (request_params ? 'automatic_payment_methods'::text)) OR ((request_params -> 'automatic_payment_methods'::text) = '{"enabled": true}'::jsonb)))
    ELSE false
END IS TRUE))) NOT VALID;
ALTER TABLE public.donation_saga_outbox VALIDATE CONSTRAINT donation_saga_outbox_request_params_check;
CREATE OR REPLACE FUNCTION private.donation_saga_outbox_provider_rules()
 RETURNS trigger
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_edge BOOLEAN;
  v_binding_status TEXT;
  v_intake_reference TEXT;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF (OLD.kind <> 'provider_request') IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_sealed'
        USING ERRCODE = '23514',
              DETAIL = 'A provider request is evidence and is never deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF (NEW.kind = 'provider_request') IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.status = 'queued'
        AND NEW.attempt_count = 0
        AND NOT NEW.outcome_unknown
        AND NEW.first_sent_at IS NULL
        AND NEW.send_deadline IS NULL
        AND NEW.lease_expires_at IS NULL
        AND NEW.provider_object_id IS NULL
        AND NEW.parked_at IS NULL
        AND NEW.park_reason IS NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_created_unsent'
        USING ERRCODE = '23514',
              DETAIL = 'A provider request is created queued, unsent, unleased, unlinked and known.';
    END IF;
    IF NEW.request_kind IN ('cancel_payment','refund') THEN
      SELECT d.stripe_payment_intent_id
        INTO v_intake_reference
        FROM public.donations AS d
       WHERE d.tenant_id = NEW.tenant_id
         AND d.id = NEW.donation_id AND (NEW.request_kind<>'refund' OR d.currency=NEW.currency);
      IF (v_intake_reference IS NOT NULL
          AND (NEW.request_params ->> 'payment_intent') = v_intake_reference) IS NOT TRUE THEN
        RAISE EXCEPTION 'provider_request_cancel_foreign_object'
          USING ERRCODE = '23514',
                DETAIL = 'A cancel names the PaymentIntent its intake recorded.';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF (current_user = 'tenant_guard') IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_guard_only'
      USING ERRCODE = '42501',
            DETAIL = 'Only the guard role changes a provider request.';
  END IF;

  IF (NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
      AND NEW.donation_id IS NOT DISTINCT FROM OLD.donation_id
      AND NEW.donor_id IS NOT DISTINCT FROM OLD.donor_id
      AND NEW.fund_id IS NOT DISTINCT FROM OLD.fund_id
      AND NEW.missionary_id IS NOT DISTINCT FROM OLD.missionary_id
      AND NEW.kind IS NOT DISTINCT FROM OLD.kind
      AND NEW.request_kind IS NOT DISTINCT FROM OLD.request_kind
      AND NEW.provider_account_ref IS NOT DISTINCT FROM OLD.provider_account_ref
      AND NEW.livemode IS NOT DISTINCT FROM OLD.livemode
      AND NEW.idempotency_key IS NOT DISTINCT FROM OLD.idempotency_key
      AND NEW.request_params::text IS NOT DISTINCT FROM OLD.request_params::text
      AND NEW.request_digest IS NOT DISTINCT FROM OLD.request_digest
      AND NEW.amount IS NOT DISTINCT FROM OLD.amount
      AND NEW.currency IS NOT DISTINCT FROM OLD.currency
      AND NEW.fee_extras::text IS NOT DISTINCT FROM OLD.fee_extras::text
      AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
      AND (OLD.first_sent_at IS NULL OR NEW.first_sent_at IS NOT DISTINCT FROM OLD.first_sent_at)
      AND (OLD.send_deadline IS NULL OR NEW.send_deadline IS NOT DISTINCT FROM OLD.send_deadline)
      AND (OLD.provider_object_id IS NULL OR NEW.provider_object_id IS NOT DISTINCT FROM OLD.provider_object_id)
      AND NEW.max_attempts >= OLD.max_attempts) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'A provider request keeps what it was created with, its send times and its object.';
  END IF;

  IF (NEW.attempt_count = OLD.attempt_count
      OR NEW.attempt_count = OLD.attempt_count + 1) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_attempt_step'
      USING ERRCODE = '23514',
            DETAIL = 'A provider request counts its attempts up one claim at a time.';
  END IF;

  IF NEW.attempt_count = OLD.attempt_count + 1 THEN
    IF (NEW.status = 'sending') IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_bad_move'
        USING ERRCODE = '23514',
              DETAIL = 'A claim moves a provider request to sending.';
    END IF;
    IF (OLD.status IN ('queued', 'retry_wait')
        OR (OLD.status = 'sending' AND OLD.lease_expires_at <= pg_catalog.clock_timestamp())) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_not_claimable'
        USING ERRCODE = '55000',
              DETAIL = 'Only a queued request, a request waiting to retry or an expired lease can be claimed.';
    END IF;
    IF OLD.first_sent_at IS NULL THEN
      NEW.first_sent_at := pg_catalog.clock_timestamp();
      NEW.send_deadline := NEW.first_sent_at + interval '23 hours';
    END IF;
    IF OLD.status = 'sending' THEN
      NEW.outcome_unknown := true;
    END IF;
    IF (pg_catalog.clock_timestamp() < NEW.lease_expires_at
        AND NEW.lease_expires_at <= NEW.send_deadline) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_window_passed'
        USING ERRCODE = '55000',
              DETAIL = 'A claim needs a live lease that ends inside the send window.';
    END IF;
  ELSE
    v_edge := (OLD.status = 'sending' AND NEW.status IN ('linked', 'refused', 'retry_wait', 'parked', 'dead_letter'))
      OR (OLD.status = 'retry_wait' AND NEW.status IN ('parked', 'dead_letter'))
      OR (OLD.status = 'queued' AND NEW.status IN ('abandoned', 'parked'))
      OR (OLD.status = 'parked' AND NEW.status IN ('adopted', 'abandoned', 'retry_wait'))
      OR (OLD.status='parked' AND OLD.first_sent_at IS NULL AND NEW.status='queued')
      OR (OLD.status='dead_letter' AND NEW.status IN ('retry_wait','abandoned','adopted'));
    IF OLD.request_kind='refund' AND OLD.status IN ('parked','dead_letter') AND NEW.status IN ('queued','retry_wait') AND
       NOT EXISTS(SELECT 1 FROM private.posted_refund_reservations r WHERE r.tenant_id=OLD.tenant_id AND r.operation_id=OLD.id
          AND r.state='held' AND r.refund_id IS NULL) THEN RAISE EXCEPTION 'Refund is no longer reserved for a send' USING ERRCODE='55000'; END IF;
    IF OLD.request_kind='refund' AND OLD.status IN ('retry_wait','parked','dead_letter','refused','abandoned')
       AND NEW.status='linked' AND EXISTS (SELECT 1 FROM private.posted_refund_reservations r WHERE r.tenant_id=OLD.tenant_id
         AND r.operation_id=OLD.id AND r.refund_id=NEW.provider_object_id) THEN v_edge:=true; END IF;
    IF v_edge IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_bad_move'
        USING ERRCODE = '23514',
              DETAIL = pg_catalog.format('No move from %s to %s.', OLD.status, NEW.status);
    END IF;
    IF NEW.status = 'parked' AND OLD.status <> 'parked' AND NOT NEW.outcome_unknown THEN
      SELECT b.status
        INTO v_binding_status
        FROM public.donations AS d
        JOIN public.payment_account_bindings AS b
          ON b.tenant_id = d.tenant_id
         AND b.id = d.payment_account_binding_id
       WHERE d.tenant_id = NEW.tenant_id
         AND d.id = NEW.donation_id;
      IF (OLD.status IN ('queued', 'retry_wait')
          AND NOT OLD.outcome_unknown
          AND v_binding_status = 'disconnected') IS NOT TRUE THEN
        RAISE EXCEPTION 'provider_request_bad_move'
          USING ERRCODE = '23514',
                DETAIL = 'A known request parks only while its binding is disconnected.';
      END IF;
    ELSIF OLD.status = 'queued' AND NEW.status = 'parked' THEN
      RAISE EXCEPTION 'provider_request_bad_move'
        USING ERRCODE = '23514',
              DETAIL = 'An unsent request parks only as known, for a disconnected binding.';
    END IF;
  END IF;

  IF OLD.status = 'sending' AND NEW.status IN ('retry_wait', 'refused', 'dead_letter') THEN
    IF (OLD.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_lease_expired'
        USING ERRCODE = '55000',
              DETAIL = 'Only a live lease moves a request out of sending to retry, refused or dead letter.';
    END IF;
  END IF;

  IF NEW.status = 'retry_wait' AND OLD.status <> 'retry_wait' THEN
    IF (GREATEST(NEW.next_attempt_at, pg_catalog.clock_timestamp()) + interval '900 seconds'
        <= NEW.send_deadline) IS NOT TRUE THEN
      RAISE EXCEPTION 'provider_request_retry_outside_window'
        USING ERRCODE = '23514',
              DETAIL = 'A retry must fall due at least 900 seconds before the send deadline.';
    END IF;
  END IF;

  IF (NOT (OLD.outcome_unknown AND NOT NEW.outcome_unknown)
      OR NEW.status IN ('linked', 'refused', 'adopted', 'abandoned')) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_unknown_cleared'
      USING ERRCODE = '23514',
            DETAIL = 'An unknown outcome is cleared only by an answer or a resolution.';
  END IF;

  IF NEW.status = 'parked' AND OLD.status <> 'parked' THEN
    NEW.parked_at := pg_catalog.clock_timestamp();
    NEW.park_reason := CASE WHEN NEW.outcome_unknown THEN 'outcome_unknown' ELSE 'binding_disconnected' END;
  ELSIF OLD.status='dead_letter' AND NEW.status IN ('adopted','abandoned') THEN
    NEW.parked_at:=pg_catalog.clock_timestamp();
    NEW.park_reason:='dead_letter';
  ELSIF (OLD.status='parked' AND NEW.status IN ('retry_wait','queued'))
     OR (OLD.parked_at IS NOT NULL AND NEW.status='linked') THEN
    NEW.parked_at := NULL;
    NEW.park_reason := NULL;
  ELSIF (NEW.parked_at IS NOT DISTINCT FROM OLD.parked_at
         AND NEW.park_reason IS NOT DISTINCT FROM OLD.park_reason) IS NOT TRUE THEN
    RAISE EXCEPTION 'provider_request_frozen'
      USING ERRCODE = '23514',
            DETAIL = 'The database alone sets and clears the parking time and reason.';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE TABLE IF NOT EXISTS private.staff_refund_activation(tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE RESTRICT);
CREATE TABLE IF NOT EXISTS private.posted_refund_reservations(
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,posted_gift_id uuid NOT NULL,donation_id uuid NOT NULL,command_id uuid NOT NULL,
 operation_id uuid NOT NULL UNIQUE,amount bigint NOT NULL CHECK(amount>0),allocations jsonb NOT NULL CHECK(jsonb_typeof(allocations)='object'),
 command_digest bytea NOT NULL, refund_id text CHECK(refund_id ~ '^re_[A-Za-z0-9]+$'),
 state text NOT NULL DEFAULT 'held' CHECK(state IN ('held','confirmed','released')),
 PRIMARY KEY(tenant_id,posted_gift_id,command_id),
 FOREIGN KEY(tenant_id,posted_gift_id) REFERENCES public.posted_gifts(tenant_id,id),
 FOREIGN KEY(tenant_id,operation_id,donation_id) REFERENCES public.donation_saga_outbox(tenant_id,id,donation_id));
CREATE UNIQUE INDEX IF NOT EXISTS posted_refund_tenant_command ON private.posted_refund_reservations(tenant_id,command_id);
CREATE INDEX IF NOT EXISTS posted_refund_held ON private.posted_refund_reservations(tenant_id,donation_id) WHERE state='held';
ALTER TABLE private.staff_refund_activation ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staff_refund_activation FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_read ON private.staff_refund_activation;
CREATE POLICY tenant_guard_read ON private.staff_refund_activation FOR SELECT TO tenant_guard USING(tenant_id=(SELECT tenant_guard.current_tenant_id()));
ALTER TABLE private.posted_refund_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.posted_refund_reservations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_isolation ON private.posted_refund_reservations;
CREATE POLICY tenant_guard_isolation ON private.posted_refund_reservations TO tenant_guard USING(tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.staff_refund_activation,private.posted_refund_reservations FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.staff_refund_activation TO tenant_guard;
GRANT SELECT,INSERT,UPDATE(state,refund_id) ON private.posted_refund_reservations TO tenant_guard;
CREATE OR REPLACE FUNCTION private.write_posted_correction(ctx tenant_guard.command_context, p_gift uuid, p_revision integer, p_command uuid, p_action text, p_proposal jsonb, p_reason text)
 RETURNS uuid
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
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
END $function$;

REVOKE ALL ON FUNCTION private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text) TO tenant_guard;
-- Readers and the reducer use exactly the same posted line balances, including a partially refunded fee.
CREATE OR REPLACE FUNCTION private.posted_refundable_balances(p_tenant uuid,p_gift uuid)
RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,posted_gift_line_id uuid,line_number integer,cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT v.tenant_id,v.posted_gift_id,v.posted_gift_line_id,v.line_number,v.effective_amount_cents FROM private.posted_gift_current_lines v
 WHERE v.tenant_id=p_tenant AND v.posted_gift_id=p_gift
 UNION ALL SELECT l.tenant_id,l.posted_gift_id,l.id,l.line_number,CASE WHEN st.is_void THEN 0 ELSE greatest(0,l.amount+coalesce((
   SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0))::bigint END
 FROM public.posted_gift_lines l JOIN private.posted_gift_revision_state st ON st.tenant_id=l.tenant_id AND st.posted_gift_id=l.posted_gift_id
 WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.is_fee_cover
$$;
REVOKE ALL ON FUNCTION private.posted_refundable_balances(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_refundable_balances(uuid,uuid) TO tenant_guard;
CREATE OR REPLACE FUNCTION private.refundable_gift_lines(p_gift uuid)
RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,posted_gift_line_id uuid,line_number integer,cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT * FROM private.posted_refundable_balances(tenant_guard.current_tenant_id(),p_gift)
$$;
CREATE OR REPLACE FUNCTION private.unreserved_refund_lines(p_gift uuid)
RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,posted_gift_line_id uuid,line_number integer,cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT l.tenant_id,l.posted_gift_id,l.posted_gift_line_id,l.line_number,greatest(0,l.cents-coalesce((
   SELECT sum((r.allocations->>l.posted_gift_line_id::text)::bigint) FROM private.posted_refund_reservations r
   WHERE r.tenant_id=l.tenant_id AND r.posted_gift_id=p_gift AND r.state='held'),0))::bigint
 FROM private.refundable_gift_lines(p_gift) l
$$;
REVOKE ALL ON FUNCTION private.unreserved_refund_lines(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.unreserved_refund_lines(uuid) TO tenant_guard;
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

-- Join by refund ID before adding money. The absolute snapshot may include
-- refunds whose IDs were omitted from the provider's embedded list.
CREATE OR REPLACE FUNCTION private.unposted_refund_cash(p_tenant uuid,p_donation uuid,p_refund text,p_attempt uuid)
RETURNS TABLE(confirmed bigint,unidentified bigint,exposed bigint,needs_review boolean)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 WITH donation AS (
   SELECT d.refund_amount,d.stripe_refund_ids,d.currency,d.provider_account_ref,d.livemode,d.stripe_payment_intent_id
   FROM public.donations d WHERE d.tenant_id=p_tenant AND d.id=p_donation
 ), attempts AS (
   SELECT coalesce(a.provider_reference_id,a.id::text) AS id,
     max(a.requested_amount) FILTER (WHERE a.state='finalized' AND (a.provider_outcome->>'status'='succeeded'
       OR (a.provider_outcome->>'status'='local_update_failed' AND a.provider_reference_id=ANY(d.stripe_refund_ids)))) AS paid,
     max(a.requested_amount) FILTER (WHERE a.state='claimed' OR a.provider_outcome->>'status' IN ('pending','requires_action','local_update_failed')) AS reserved
   FROM public.contribution_refund_attempts a CROSS JOIN donation d
   WHERE a.tenant_id=p_tenant AND a.donation_id=p_donation AND a.id IS DISTINCT FROM p_attempt
   GROUP BY 1
 ), ledger AS (
   SELECT f.refund_id AS id,f.state,f.amount FROM private.gift_refunds f
   WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation
 ), archived AS (
   SELECT f.refund_id AS id,f.amount FROM private.legacy_refund_effects f CROSS JOIN donation d
   WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.currency=d.currency
 ), review AS (
   SELECT item->>'id' AS id,max((item->>'amount')::bigint) AS amount
   FROM public.stripe_connect_events e CROSS JOIN donation d
   CROSS JOIN LATERAL jsonb_array_elements(CASE
     WHEN e.event_type='charge.refunded' AND jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array'
     THEN e.raw_payload#>'{data,object,refunds,data}' ELSE jsonb_build_array(e.raw_payload#>'{data,object}') END) item
   WHERE e.tenant_id=p_tenant AND e.processing_status='deferred' AND (e.processing_outcome->>'outcome'='needs_review' OR e.processing_outcome?'unidentified_refund')
     AND e.processing_outcome->>'donation_id'=p_donation::text AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
     AND e.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
     AND item->>'object'='refund' AND item->>'id' ~ '^re_[A-Za-z0-9]+$' AND item->>'amount' ~ '^[1-9][0-9]{0,14}$'
   GROUP BY 1
 ), by_id AS (
   SELECT id,CASE WHEN l.state='failed' THEN 0 ELSE greatest(a.paid,h.amount,CASE WHEN l.state='confirmed' THEN l.amount END,0) END AS paid,
     CASE WHEN l.state='failed' THEN 0 ELSE greatest(a.reserved,CASE WHEN l.state='pending' THEN l.amount END,0) END AS held,
     l.state='confirmed' OR id=ANY(d.stripe_refund_ids) AS reflected,r.amount AS review_amount,
     l.state='confirmed' AND a.paid IS NOT NULL AND a.paid<>l.amount AS disputed_amount
   FROM attempts a FULL JOIN ledger l USING(id) FULL JOIN archived h USING(id) FULL JOIN review r USING(id) CROSS JOIN donation d
 ), totals AS (
   SELECT coalesce(sum(paid),0)::bigint AS paid,coalesce(sum(paid) FILTER(WHERE reflected),0)::bigint AS reflected,
     coalesce(sum(greatest(paid,held,review_amount)) FILTER(WHERE id IS DISTINCT FROM p_refund),0)::bigint AS exposure,
     coalesce(bool_or(review_amount IS NOT NULL OR disputed_amount),false) AS review FROM by_id
 )
 SELECT t.paid,greatest(0,d.refund_amount-t.reflected),t.exposure,t.review FROM totals t CROSS JOIN donation d
$$;
REVOKE ALL ON FUNCTION private.unposted_refund_cash(uuid,uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.unposted_refund_cash(uuid,uuid,text,uuid) TO tenant_guard;

-- Only a change in refund membership can wake a snapshot held for missing IDs.
-- The reducer still validates the event, currency, amount and available cash.
CREATE OR REPLACE FUNCTION private.retry_identified_refunds() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 UPDATE public.stripe_connect_events e
 SET processing_outcome=(e.processing_outcome-'refund_attempt')||'{"outcome":"deferred_to_wp8c"}'::jsonb,
     next_attempt_at=pg_catalog.clock_timestamp()
 WHERE e.tenant_id=NEW.tenant_id AND e.provider_account_id=NEW.provider_account_ref AND e.livemode=NEW.livemode
   AND e.processing_status='deferred' AND e.processing_outcome->>'outcome'='needs_review'
   AND e.processing_outcome->>'unidentified_refund' IS NOT NULL AND e.processing_outcome->>'donation_id'=NEW.id::text;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.retry_identified_refunds() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE OR REPLACE TRIGGER retry_identified_refunds AFTER UPDATE OF stripe_refund_ids ON public.donations
 FOR EACH ROW WHEN (OLD.stripe_refund_ids IS DISTINCT FROM NEW.stripe_refund_ids)
 EXECUTE FUNCTION private.retry_identified_refunds();

CREATE OR REPLACE FUNCTION private.available_dispute_cents(p_tenant uuid, p_donation uuid, p_dispute text, p_refund text, p_attempt uuid)
 RETURNS bigint
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=d.tenant_id AND g.donation_id=d.id)
 THEN (SELECT greatest(0,d.amount-cash.unidentified-cash.exposed-coalesce(q.lost,0)-coalesce(q.reserved,0))
       FROM private.unposted_refund_cash(p_tenant,p_donation,p_refund,p_attempt) cash)
 ELSE greatest(0,least(
   d.amount-greatest(coalesce(d.refund_amount,0)-coalesce((SELECT max(a.requested_amount) FROM public.contribution_refund_attempts a
     WHERE a.tenant_id=d.tenant_id AND a.donation_id=d.id AND a.state='finalized' AND a.provider_outcome->>'status'='local_update_failed'
       AND a.provider_reference_id=p_refund AND p_refund=ANY(d.stripe_refund_ids) AND d.refund_amount>=a.requested_amount),0),coalesce(r.confirmed,0)+coalesce(a.recorded,0))-coalesce(q.lost,0),
   coalesce((SELECT g.amount+coalesce((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
       WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id),0)
     FROM public.posted_gifts g WHERE g.tenant_id=p_tenant AND g.donation_id=p_donation),d.amount))
   -coalesce(r.pending,0)-coalesce(q.reserved,0)-coalesce(a.claimed,0)-coalesce((SELECT sum(v.amount) FROM private.posted_refund_reservations v
    WHERE v.tenant_id=p_tenant AND v.donation_id=p_donation AND v.state='held'
      AND (p_refund IS NULL OR v.refund_id IS DISTINCT FROM p_refund)
      AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=v.tenant_id AND f.donation_id=v.donation_id
        AND f.refund_id=v.refund_id AND f.state='pending')),0))::bigint END
 FROM public.donations d
 CROSS JOIN LATERAL (SELECT sum(f.amount) FILTER(WHERE f.state='confirmed' OR seen.in_donation) AS confirmed,
     sum(f.amount) FILTER(WHERE f.state='pending' AND NOT seen.in_donation AND f.refund_id IS DISTINCT FROM p_refund) AS pending
   FROM private.gift_refunds f
   -- A late pending event can describe a refund already applied to the donation.
   CROSS JOIN LATERAL (SELECT (f.state='pending' AND d.refund_amount>0 AND f.refund_id=ANY(d.stripe_refund_ids)
     AND EXISTS(SELECT 1 FROM public.contribution_refund_attempts ra
       WHERE ra.tenant_id=f.tenant_id AND ra.donation_id=f.donation_id AND ra.provider_reference_id=f.refund_id
         AND ra.requested_amount=f.amount AND ra.provider_outcome->>'status'='local_update_failed')) IS TRUE AS in_donation) seen
   WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id) r
 CROSS JOIN LATERAL (SELECT sum(c.amount_cents) FILTER(WHERE c.status='lost') AS lost,
     sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute) AS reserved
   FROM public.gift_disputes c WHERE c.tenant_id=d.tenant_id AND c.donation_id=d.id) q
 -- A successful provider refund can fail before or after the donation update.
 -- Only credit overlap with its aggregate for the same recorded refund ID.
 CROSS JOIN LATERAL (SELECT sum(ra.requested_amount) FILTER (WHERE NOT reflected.in_donation) AS claimed,
     sum(ra.requested_amount) FILTER (WHERE reflected.in_donation) AS recorded
    FROM public.contribution_refund_attempts ra
    CROSS JOIN LATERAL (SELECT (ra.provider_outcome->>'status'='local_update_failed'
      AND ra.provider_reference_id=ANY(d.stripe_refund_ids) AND d.refund_amount>0) IS TRUE AS in_donation) reflected
    WHERE ra.tenant_id=d.tenant_id AND ra.donation_id=d.id AND ra.id IS DISTINCT FROM p_attempt
      AND (p_refund IS NULL OR ra.provider_reference_id IS DISTINCT FROM p_refund)
      AND (ra.state='claimed' OR ra.provider_outcome->>'status' IN ('pending','requires_action','local_update_failed'))
      AND NOT EXISTS(SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id
        AND f.refund_id=ra.provider_reference_id AND f.state IN ('pending','confirmed'))) a
 WHERE d.tenant_id=p_tenant AND d.id=p_donation
$function$;
DO $upgrade$
DECLARE body text:=pg_catalog.pg_get_functiondef('private.check_dispute_refund_claim()'::regprocedure);
 before_text constant text:=$before$   PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
     AND d.intake_format='line_based' FOR NO KEY UPDATE NOWAIT;
 ELSE
   PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
     AND d.intake_format='line_based' FOR NO KEY UPDATE;
 END IF;
 IF FOUND AND EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=NEW.tenant_id AND c.donation_id=NEW.donation_id AND c.status IN ('open','lost'))
   AND NEW.requested_amount>private.available_dispute_cents(NEW.tenant_id,NEW.donation_id,NULL,NEW.provider_reference_id,NEW.id) THEN
   RAISE EXCEPTION 'Refund exceeds the unreserved balance.' USING ERRCODE='23514';
 END IF;
$before$;
 after_text constant text:=$after$   PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
     FOR NO KEY UPDATE NOWAIT;
 ELSE
   PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
     FOR NO KEY UPDATE;
 END IF;
 IF FOUND AND NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=NEW.tenant_id AND g.donation_id=NEW.donation_id)
   AND EXISTS(SELECT 1 FROM private.unposted_refund_cash(NEW.tenant_id,NEW.donation_id,NULL,NEW.id) c WHERE c.unidentified>0 OR c.needs_review) THEN
   RAISE EXCEPTION 'gift_refund_needs_review' USING ERRCODE='40001',
     DETAIL='Reconcile the refund IDs, amounts and currencies with the charge before requesting another refund.';
 END IF;
 IF FOUND
   AND NEW.requested_amount>private.available_dispute_cents(NEW.tenant_id,NEW.donation_id,NULL,NEW.provider_reference_id,NEW.id) THEN
   RAISE EXCEPTION 'Refund exceeds the unreserved balance.' USING ERRCODE='23514';
 END IF;
$after$;
BEGIN
 IF strpos(body,after_text)>0 THEN RETURN; END IF;
 IF strpos(body,before_text)=0 OR strpos(substr(body,strpos(body,before_text)+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.check_dispute_refund_claim()';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $upgrade$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $upgrade$
DECLARE body text:=pg_catalog.pg_get_functiondef('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)'::regprocedure);
 before_text constant text:=$before$UPDATE public.donations d SET refund_amount=known,refunded_at=now()$before$;
 after_text constant text:=$after$UPDATE public.donations d SET refund_amount=greatest(d.refund_amount,known),refunded_at=now()$after$;
BEGIN
 IF strpos(body,after_text)>0 THEN RETURN; END IF;
 IF strpos(body,before_text)=0 OR strpos(substr(body,strpos(body,before_text)+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.reduce_deferred_refund(uuid,uuid,integer)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $upgrade$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
DO $upgrade$
DECLARE body text:=pg_catalog.pg_get_functiondef('private.finish_preposted_refunds()'::regprocedure);
 before_text constant text:=$before$UPDATE public.donations d SET refund_amount=total,refunded_at=now()$before$;
 after_text constant text:=$after$UPDATE public.donations d SET refund_amount=greatest(d.refund_amount,total),refunded_at=now()$after$;
BEGIN
 IF strpos(body,after_text)>0 THEN RETURN; END IF;
 IF strpos(body,before_text)=0 OR strpos(substr(body,strpos(body,before_text)+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.finish_preposted_refunds()';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $upgrade$;
CREATE OR REPLACE FUNCTION private.valid_refund_lines(p_tenant uuid,p_gift uuid,p_amount bigint,p_lines jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF jsonb_typeof(p_lines) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_each(p_lines) a WHERE a.key !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
   OR jsonb_typeof(a.value)<>'number' OR a.value::text !~ '^[1-9][0-9]{0,14}$') THEN RETURN false; END IF;
 PERFORM a.line_id FROM private.refund_allocations(p_tenant,p_gift,p_amount,p_lines) a;
 RETURN true;
EXCEPTION WHEN invalid_parameter_value THEN RETURN false;
END $$;
REVOKE ALL ON FUNCTION private.valid_refund_lines(uuid,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.valid_refund_lines(uuid,uuid,bigint,jsonb) TO tenant_guard;
CREATE OR REPLACE FUNCTION private.reserve_posted_refund(ctx tenant_guard.command_context,p_gift uuid,p_amount bigint,p_lines jsonb,p_command uuid,p_reason text,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE intake record; binding text; prior record; allocations jsonb; digest bytea; params jsonb; op uuid:=pg_catalog.gen_random_uuid();
BEGIN
 PERFORM private.require_fresh_staff_proof(ctx.tenant_id,ctx.actor_id);
 SELECT b.status INTO binding FROM public.posted_gifts g JOIN public.donations d ON d.tenant_id=g.tenant_id AND d.id=g.donation_id
 JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id AND b.provider_account_ref=d.provider_account_ref AND b.livemode=d.livemode
 WHERE g.tenant_id=ctx.tenant_id AND g.id=p_gift AND g.posting_kind='online_intake' FOR SHARE OF b;
 IF NOT FOUND THEN RAISE EXCEPTION 'Online gift not found' USING ERRCODE='P0002'; END IF;
 SELECT d.id,d.status,d.stripe_payment_intent_id,d.provider_account_ref,d.livemode,d.currency INTO STRICT intake
 FROM public.donations d JOIN public.posted_gifts g ON g.tenant_id=d.tenant_id AND g.donation_id=d.id
 WHERE g.tenant_id=ctx.tenant_id AND g.id=p_gift FOR NO KEY UPDATE OF d;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift::text,2681));
 digest:=pg_catalog.sha256(pg_catalog.convert_to(jsonb_build_array(ctx.actor_id,ctx.assignment_id,p_amount,p_lines,p_reason)::text,'UTF8'));
 SELECT r.operation_id,r.command_digest INTO prior FROM private.posted_refund_reservations r
 WHERE r.tenant_id=ctx.tenant_id AND r.posted_gift_id=p_gift AND r.command_id=p_command;
 IF FOUND THEN
   IF prior.command_digest<>digest THEN RAISE EXCEPTION 'Refund command already used' USING ERRCODE='23505'; END IF;
   RETURN jsonb_build_object('id',prior.operation_id,'status','queued');
 END IF;
 IF p_revision IS NOT NULL AND p_revision IS DISTINCT FROM private.posted_action_revision(ctx.tenant_id,p_gift) THEN
   RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001';
 END IF;
 IF NOT EXISTS(SELECT 1 FROM private.staff_refund_activation a WHERE a.tenant_id=ctx.tenant_id)
 OR binding NOT IN ('active','restricted') OR intake.status<>'completed' OR intake.stripe_payment_intent_id IS NULL THEN
   RAISE EXCEPTION 'Refund unavailable' USING ERRCODE='55000'; END IF;
 IF EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=ctx.tenant_id AND c.donation_id=intake.id AND c.status='open') THEN
   RAISE EXCEPTION 'Gift has an open dispute' USING ERRCODE='55000'; END IF;
 IF p_command IS NULL OR p_amount IS NULL OR p_amount NOT BETWEEN 1 AND private.available_dispute_cents(ctx.tenant_id,intake.id,NULL,NULL,NULL) THEN
   RAISE EXCEPTION 'Refund exceeds available balance' USING ERRCODE='22023'; END IF;
 IF p_lines IS NOT NULL THEN
   IF jsonb_typeof(p_lines)<>'object' THEN RAISE EXCEPTION 'Invalid refund allocations' USING ERRCODE='22023'; END IF;
   IF EXISTS(SELECT 1 FROM jsonb_each(p_lines) a WHERE a.key !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
     OR jsonb_typeof(a.value)<>'number' OR a.value::text !~ '^[1-9][0-9]{0,14}$') THEN
     RAISE EXCEPTION 'Invalid refund allocations' USING ERRCODE='22023'; END IF;
 END IF;
 SELECT jsonb_object_agg(a.line_id,a.cents) INTO STRICT allocations FROM private.refund_allocations(ctx.tenant_id,p_gift,p_amount,p_lines) a;
 params:=jsonb_build_object('amount',p_amount,'payment_intent',intake.stripe_payment_intent_id,'metadata',jsonb_build_object('asym_operation',op,'asym_intake',intake.id));
 INSERT INTO public.donation_saga_outbox(id,tenant_id,donation_id,amount,currency,idempotency_key,status,next_attempt_at,request_kind,provider_account_ref,livemode,request_params,request_digest)
 VALUES(op,ctx.tenant_id,intake.id,p_amount,intake.currency,'gift:'||intake.id||':refund:'||op,'queued',clock_timestamp(),'refund',intake.provider_account_ref,intake.livemode,params,encode(sha256(convert_to(params::text,'UTF8')),'hex'));
 INSERT INTO private.posted_refund_reservations(tenant_id,posted_gift_id,donation_id,command_id,operation_id,amount,allocations,command_digest)
 VALUES(ctx.tenant_id,p_gift,intake.id,p_command,op,p_amount,allocations,digest);
 INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
 VALUES(ctx.tenant_id,ctx.actor_id,'posted_refund_requested','posted_gift',p_gift::text,jsonb_build_object('operation_id',op,'assignment_id',ctx.assignment_id,'reason',p_reason,'amount',p_amount));
 RETURN jsonb_build_object('id',op,'status','queued');
END $$;
REVOKE ALL ON FUNCTION private.reserve_posted_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.reserve_posted_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.posted_action_needs_approval(p_tenant uuid,p_action text)
RETURNS boolean LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce((SELECT p_action=ANY(p.stronger_approval_categories) OR
   (p.ownership_mode='separation_of_duties' AND NOT p_action=ANY(p.suppressed_gates))
   FROM public.contribution_approval_policies p WHERE p.tenant_id=p_tenant FOR SHARE),true)
$$;
REVOKE ALL ON FUNCTION private.posted_action_needs_approval(uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_action_needs_approval(uuid,text) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.posted_action_revision(p_tenant uuid,p_gift uuid)
RETURNS integer LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT s.revision FROM private.posted_gift_revision_state s WHERE s.tenant_id=p_tenant AND p_tenant=authz.request_tenant_id() AND s.posted_gift_id=p_gift
$$;
REVOKE ALL ON FUNCTION private.posted_action_revision(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_action_revision(uuid,uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.request_gift_refund(p_tenant_id uuid,p_gift_id uuid,p_amount bigint,p_lines jsonb,p_command uuid,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx tenant_guard.command_context; reason text;
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.run_refunds');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.run_refunds');
 reason:=private.confirm_contribution_change(p_reason,p_confirmed);
 IF NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=p_tenant_id AND g.id=p_gift_id) THEN RAISE EXCEPTION 'Gift not found' USING ERRCODE='P0002'; END IF;
 IF private.posted_action_needs_approval(p_tenant_id,'refund') THEN RETURN jsonb_build_object('status','approval_required'); END IF;
 RETURN private.reserve_posted_refund(ctx,p_gift_id,p_amount,p_lines,p_command,reason,NULL);
END $$;
CREATE OR REPLACE FUNCTION tenant_guard.correct_posted_gift(p_tenant_id uuid,p_gift_id uuid,p_revision integer,p_command uuid,p_action text,p_proposal jsonb,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx tenant_guard.command_context; reason text; id uuid;
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.apply_corrections');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.apply_corrections');
 reason:=private.confirm_contribution_change(p_reason,p_confirmed);
 IF NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=p_tenant_id AND g.id=p_gift_id) THEN RAISE EXCEPTION 'Gift not found' USING ERRCODE='P0002'; END IF;
 IF private.posted_action_needs_approval(p_tenant_id,p_action) THEN RETURN jsonb_build_object('status','approval_required'); END IF;
 id:=private.write_posted_correction(ctx,p_gift_id,p_revision,p_command,p_action,p_proposal,reason);
 RETURN jsonb_build_object('id',id,'status','applied');
END $$;
REVOKE ALL ON FUNCTION tenant_guard.request_gift_refund(uuid,uuid,bigint,jsonb,uuid,text,boolean),tenant_guard.correct_posted_gift(uuid,uuid,integer,uuid,text,jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_gift_refund(uuid,uuid,bigint,jsonb,uuid,text,boolean),tenant_guard.correct_posted_gift(uuid,uuid,integer,uuid,text,jsonb,text,boolean) TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
CREATE OR REPLACE FUNCTION public.request_gift_refund(p_gift_id uuid,p_amount bigint,p_lines jsonb,p_command uuid,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT tenant_guard.request_gift_refund(authz.request_tenant_id(),p_gift_id,p_amount,p_lines,p_command,p_reason,p_confirmed)
$$;
CREATE OR REPLACE FUNCTION public.correct_posted_gift(p_gift_id uuid,p_revision integer,p_command uuid,p_action text,p_proposal jsonb,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT tenant_guard.correct_posted_gift(authz.request_tenant_id(),p_gift_id,p_revision,p_command,p_action,p_proposal,p_reason,p_confirmed)
$$;
REVOKE ALL ON FUNCTION public.request_gift_refund(uuid,bigint,jsonb,uuid,text,boolean),public.correct_posted_gift(uuid,integer,uuid,text,jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.request_gift_refund(uuid,bigint,jsonb,uuid,text,boolean),public.correct_posted_gift(uuid,integer,uuid,text,jsonb,text,boolean) TO authenticated;

GRANT SELECT(expected_revision),INSERT(expected_revision) ON public.contribution_correction_requests TO tenant_guard;
UPDATE public.contribution_correction_requests r SET expected_revision=s.revision::text FROM private.posted_gift_revision_state s
 WHERE r.tenant_id=s.tenant_id AND r.posted_gift_id=s.posted_gift_id AND r.status='decision_pending' AND r.expected_revision IS NULL;
CREATE OR REPLACE FUNCTION private.preposted_refund_matches(p_tenant uuid,p_donation uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM public.donations d WHERE d.tenant_id=p_tenant AND d.id=p_donation
   AND d.refund_amount BETWEEN 1 AND d.amount-1 AND d.refund_amount=(
     SELECT sum(f.amount) FROM private.gift_refunds f WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id
       AND f.account=d.provider_account_ref AND f.livemode=d.livemode AND f.currency=d.currency AND f.state='confirmed' AND NOT f.posted)
   AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.state='pending'))
$$;
REVOKE ALL ON FUNCTION private.preposted_refund_matches(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.preposted_refund_matches(uuid,uuid) TO tenant_guard,service_role;
-- Called from the bound scheduler query and the posting guard. Only a signed
-- confirmed unposted refund on the original intake can clear this attempt.
CREATE OR REPLACE FUNCTION private.preposted_attempt_matches(p_tenant uuid,p_donation uuid,p_reference text,p_amount bigint)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM private.gift_refunds f JOIN public.donations d ON d.tenant_id=f.tenant_id AND d.id=f.donation_id
   WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.refund_id=p_reference AND f.amount=p_amount
     AND f.account=d.provider_account_ref AND f.livemode=d.livemode AND f.currency=d.currency AND f.state='confirmed' AND NOT f.posted)
$$;
REVOKE ALL ON FUNCTION private.preposted_attempt_matches(uuid,uuid,text,bigint) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.preposted_attempt_matches(uuid,uuid,text,bigint) TO tenant_guard,service_role;

CREATE OR REPLACE FUNCTION private.auto_post_refund_or_deferred(p_tenant_id uuid, p_staged_gift_id uuid, p_donation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_donation RECORD;
BEGIN
  IF EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=p_tenant_id AND c.donation_id=p_donation_id AND c.status='open') THEN
    RETURN pg_catalog.jsonb_build_object('outcome','waiting','waiting_on','dispute_reserved','tenant_id',p_tenant_id,'staged_gift_id',p_staged_gift_id);
  END IF;
  SELECT d.stripe_payment_intent_id, d.provider_account_ref, d.livemode INTO v_donation
    FROM public.donations AS d WHERE d.tenant_id = p_tenant_id AND d.id = p_donation_id;
  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.donation_id = p_donation_id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'refund_reserved',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.donation_id = p_donation_id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
       AND NOT (coalesce(r.provider_outcome->>'status','') IN ('local_update_failed','succeeded')
         AND private.preposted_attempt_matches(r.tenant_id,r.donation_id,r.provider_reference_id,r.requested_amount))
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'staged_gift_refunded_or_closed',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = p_tenant_id
     WHERE l.tenant_id = p_tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = p_donation_id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'deferred_event',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;
  RETURN NULL;
END;
$function$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant_status TEXT;
  v_policy RECORD;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_workers UUID[];
  v_restricted UUID[];
  v_large TEXT;
  v_holds JSONB;
  v_recorded JSONB;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_seen INTEGER;
  v_failed_sqlstate TEXT;
  v_failed_runs INTEGER;
  v_count_only BOOLEAN;
  v_lock_timeout TEXT;
  v_deadline TIMESTAMPTZ;
  v_answer JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Automatic posting runs only at READ COMMITTED.';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  v_seen := private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id);

  BEGIN
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT d.id,
           d.status,
           d.legal_entity_id,
           d.payment_account_binding_id,
           d.provider_account_ref,
           d.livemode,
           d.stripe_payment_intent_id,
           d.is_anonymous,
           d.gift_date,
           d.created_at,
           d.refund_amount,
           d.site_id,
           d.entry_surface,
           d.source_code_id
      INTO v_donation
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donation_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    SELECT g.id,
           g.donor_id,
           g.legal_entity_id,
           g.amount,
           g.currency,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.status IN ('refunded', 'voided', 'failed')
       OR v_donation.status = 'refunded'
       OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_donation.status IS DISTINCT FROM 'completed' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'payment_not_final',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.donor_id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_donor_required',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      RETURN v_answer;
    END IF;

    SELECT pg_catalog.sum(a.amount),
           COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
      INTO v_line_total, v_fee_total
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id;

    IF v_line_total IS NULL OR v_line_total <> v_gift.amount THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_allocations_unbalanced',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
      INTO v_workers
      FROM (
        SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = p_staged_gift_id
      ) AS w
     WHERE w.missionary_id IS NOT NULL;

    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id IN (
          SELECT m.party_id
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.id = ANY (v_workers)
        )
      ORDER BY p.id
        FOR SHARE OF p;

    SELECT COALESCE(pg_catalog.array_agg(w.missionary_id ORDER BY w.missionary_id), ARRAY[]::UUID[])
      INTO v_restricted
      FROM pg_catalog.unnest(v_workers) AS w(missionary_id)
      LEFT JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id = w.missionary_id
      LEFT JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

    v_holds := '[]'::JSONB;
    IF pg_catalog.cardinality(v_restricted) > 0 THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', 'restricted_worker',
        'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
    END IF;

    v_large := private.money_large_gift_hold(v_gift.amount, v_gift.currency, v_policy.large_gift_threshold_cents);
    IF v_large IS NOT NULL THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', v_large,
        'details', pg_catalog.jsonb_build_object(
          'amount', v_gift.amount,
          'currency', v_gift.currency,
          'threshold_cents', v_policy.large_gift_threshold_cents)));
    END IF;

    v_now := pg_catalog.clock_timestamp();

    IF pg_catalog.jsonb_array_length(v_holds) > 0 THEN
      INSERT INTO public.staged_gift_holds (
        tenant_id,
        staged_gift_id,
        donation_id,
        legal_entity_id,
        reason,
        details
      )
      SELECT p_tenant_id,
             p_staged_gift_id,
             v_donation.id,
             v_gift.legal_entity_id,
             h.value ->> 'reason',
             h.value -> 'details'
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      UPDATE public.staged_gifts AS g
         SET review_reason = 'held',
             updated_at = v_now
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_staged_gift_id;

      SELECT pg_catalog.jsonb_agg(h.value -> 'reason')
        INTO v_recorded
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      INSERT INTO public.audit_logs (
        tenant_id,
        user_id,
        action,
        resource_type,
        resource_id,
        details
      )
      VALUES (
        p_tenant_id,
        NULL,
        'staged_gift_held',
        'staged_gift',
        p_staged_gift_id::TEXT,
        pg_catalog.jsonb_build_object(
          'held_by_mode', 'auto',
          'auto_posting_policy_version', v_policy.auto_posting_version,
          'reasons', v_recorded
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', v_recorded,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT le.legal_name, le.country_code, le.tax_id
      INTO v_entity
      FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id
       AND le.id = v_gift.legal_entity_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'legal_entity_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT dn.name, dn.address
      INTO v_donor
      FROM public.donors AS dn
     WHERE dn.tenant_id = p_tenant_id
       AND dn.id = v_gift.donor_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'donor_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_entity.country_code IS DISTINCT FROM 'US' THEN
      v_eligibility := 'issuer_not_supported';
      v_ineligibility := 'issuer_not_supported';
    ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
      v_eligibility := 'issuer_tax_id_missing';
      v_ineligibility := 'issuer_tax_id_missing';
    ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
      v_eligibility := 'donor_legal_name_missing';
      v_ineligibility := 'donor_legal_name_missing';
    ELSE
      v_eligibility := 'eligible';
      v_ineligibility := NULL;
    END IF;

    v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);

    INSERT INTO public.posted_gifts (
      tenant_id,
      donation_id,
      staged_gift_id,
      source_occurrence_key,
      posting_kind,
      donor_id,
      legal_entity_id,
      payment_account_binding_id,
      is_anonymous,
      amount,
      fee_cover_amount_cents,
      currency,
      gift_date,
      site_id,
      entry_surface,
      source_code_id,
      recorded_outside_asym,
      import_batch_id,
      receipt_eligibility,
      receipt_ineligibility_reason,
      posted_by_mode,
      posted_by_user_id,
      posted_by_assignment_id,
      auto_posting_policy_version,
      posted_at
    )
    VALUES (
      p_tenant_id,
      v_donation.id,
      p_staged_gift_id,
      'donation:' || v_donation.id::TEXT,
      'online_intake',
      v_gift.donor_id,
      v_gift.legal_entity_id,
      v_donation.payment_account_binding_id,
      COALESCE(v_donation.is_anonymous, false),
      v_gift.amount,
      v_fee_total,
      v_gift.currency,
      v_gift_date,
      v_donation.site_id,
      v_donation.entry_surface,
      v_donation.source_code_id,
      false,
      NULL,
      v_eligibility,
      v_ineligibility,
      'auto',
      NULL,
      NULL,
      v_policy.auto_posting_version,
      v_now
    )
    RETURNING id INTO v_posted_gift_id;

    INSERT INTO public.posted_gift_lines (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      currency,
      line_number,
      fund_id,
      missionary_id,
      is_fee_cover,
      amount
    )
    SELECT p_tenant_id,
           v_posted_gift_id,
           v_gift.legal_entity_id,
           v_gift.currency,
           a.line_number,
           a.fund_id,
           a.missionary_id,
           a.is_fee_cover,
           a.amount
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number;

    v_receipt_fact_id := NULL;
    v_receipt_number := NULL;

    IF v_eligibility = 'eligible' THEN
      v_lines_snapshot := private.receipt_fact_lines(p_tenant_id, p_staged_gift_id);

      INSERT INTO public.legal_entity_receipt_sequences (
        tenant_id,
        legal_entity_id,
        next_number,
        updated_at
      )
      VALUES (
        p_tenant_id,
        v_gift.legal_entity_id,
        2,
        v_now
      )
      ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
        SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
            updated_at = v_now
      RETURNING next_number - 1 INTO v_receipt_number;

      INSERT INTO public.gift_receipt_facts (
        tenant_id,
        posted_gift_id,
        legal_entity_id,
        donor_id,
        receipt_number,
        facts_version,
        fact_reason,
        donor_legal_name,
        donor_address,
        issuer_legal_name,
        issuer_country_code,
        issuer_tax_id,
        currency,
        gift_date,
        total_amount_cents,
        tax_deductible_amount_cents,
        lines_snapshot,
        issued_at
      )
      VALUES (
        p_tenant_id,
        v_posted_gift_id,
        v_gift.legal_entity_id,
        v_gift.donor_id,
        v_receipt_number,
        1,
        'initial',
        pg_catalog.btrim(v_donor.name),
        v_donor.address,
        v_entity.legal_name,
        v_entity.country_code,
        v_entity.tax_id,
        v_gift.currency,
        v_gift_date,
        v_gift.amount,
        v_gift.amount,
        v_lines_snapshot,
        v_now
      )
      RETURNING id INTO v_receipt_fact_id;
    END IF;

    UPDATE public.staged_gifts AS g
       SET status = 'posted',
           posted_at = v_now,
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_posted',
      'posted_gift',
      v_posted_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'posted_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'staged_gift_id', p_staged_gift_id,
        'receipt_eligibility', v_eligibility,
        'receipt_fact_id', v_receipt_fact_id,
        'receipt_number', v_receipt_number
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'posted',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', v_posted_gift_id,
      'auto_posting_policy_version', v_policy.auto_posting_version,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    );
  EXCEPTION
    WHEN query_canceled OR OTHERS THEN
      GET STACKED DIAGNOSTICS v_failed_sqlstate = RETURNED_SQLSTATE;
  END;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  v_deadline := pg_catalog.clock_timestamp() + LEAST(
    INTERVAL '3 seconds', NULLIF(v_lock_timeout::INTERVAL, INTERVAL '0')
  );

  <<recover>>
  BEGIN
    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_count_only := v_failed_sqlstate IN ('40001', '40P01', '55P03', '57014') AND v_seen < 2;
    IF NOT v_count_only THEN
      PERFORM private.limit_auto_post_lock_wait(v_deadline);
      PERFORM 1
         FROM public.donations AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.id = v_donation_id
          FOR NO KEY UPDATE;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    -- Recompute the remaining budget before each locking statement. PostgreSQL
    -- applies lock_timeout separately to each wait within that statement.
    SELECT g.id,
           g.legal_entity_id,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation_id)
       ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    SELECT d.status, d.refund_amount INTO v_donation FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = v_donation_id;
    IF v_gift.status IN ('refunded', 'voided', 'failed') OR v_donation.status = 'refunded'
       OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT private.preposted_refund_matches(p_tenant_id,v_donation_id)) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused', 'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', p_tenant_id, 'staged_gift_id', p_staged_gift_id);
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id),
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    v_answer := private.auto_post_refund_or_deferred(p_tenant_id, p_staged_gift_id, v_donation_id);
    IF v_answer IS NOT NULL THEN
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    v_failed_runs := private.count_auto_post_failure(
      p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);

    IF v_count_only THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'failed',
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
      EXIT recover;
    END IF;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.staged_gift_holds (
      tenant_id,
      staged_gift_id,
      donation_id,
      legal_entity_id,
      reason,
      details
    )
    VALUES (
      p_tenant_id,
      p_staged_gift_id,
      v_donation_id,
      v_gift.legal_entity_id,
      'auto_post_failed',
      pg_catalog.jsonb_build_object(
        'sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_now := pg_catalog.clock_timestamp();

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    UPDATE public.staged_gifts AS g
       SET review_reason = 'held',
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    PERFORM private.limit_auto_post_lock_wait(v_deadline);
    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_held',
      'staged_gift',
      p_staged_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'held_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'reasons', pg_catalog.jsonb_build_array('auto_post_failed'),
        'failed_sqlstate', v_failed_sqlstate,
        'failed_runs', v_failed_runs
      )
    );

    v_answer := pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'recorded', pg_catalog.jsonb_build_array('auto_post_failed'),
      'failed_sqlstate', v_failed_sqlstate,
      'failed_runs', v_failed_runs,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );


  END recover;
  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
  RETURN v_answer;
END;
$function$;
CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_workers UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
         d.legal_entity_id,
         d.payment_account_binding_id,
         d.provider_account_ref,
         d.livemode,
         d.stripe_payment_intent_id,
         d.is_anonymous,
         d.gift_date,
         d.created_at,
         d.refund_amount,
         d.site_id,
         d.entry_surface,
         d.source_code_id
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT (
       v_donation.refund_amount<v_gift.amount AND v_donation.refund_amount=(
         SELECT COALESCE(sum(f.amount),0) FROM private.gift_refunds f WHERE f.tenant_id=v_ctx.tenant_id
          AND f.donation_id=v_donation.id AND f.state='confirmed' AND NOT f.posted))) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
       AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
         AND f.donation_id=r.donation_id AND f.account=v_donation.provider_account_ref AND f.livemode=v_donation.livemode
         AND f.refund_id=r.provider_reference_id AND f.amount=r.requested_amount AND f.state='confirmed'
         AND f.currency=v_gift.currency AND NOT f.posted AND r.provider_outcome->>'status' IN ('succeeded','local_update_failed'))
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
    INTO v_workers
    FROM (
      SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
    ) AS w
   WHERE w.missionary_id IS NOT NULL;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id IN (
        SELECT m.party_id
          FROM public.missionaries AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.id = ANY (v_workers)
      )
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.posted_gifts (
    tenant_id,
    donation_id,
    staged_gift_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    payment_account_binding_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    site_id,
    entry_surface,
    source_code_id,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id,
    auto_posting_policy_version,
    posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_donation.id,
    p_staged_gift_id,
    'donation:' || v_donation.id::TEXT,
    'online_intake',
    v_gift.donor_id,
    v_gift.legal_entity_id,
    v_donation.payment_account_binding_id,
    COALESCE(v_donation.is_anonymous, false),
    v_gift.amount,
    v_fee_total,
    v_gift.currency,
    v_gift_date,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
    v_now
  )
  RETURNING id INTO v_posted_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    v_lines_snapshot := private.receipt_fact_lines(v_ctx.tenant_id, p_staged_gift_id);

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_gift.legal_entity_id,
      2,
      v_now
    )
    ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
      SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
          updated_at = v_now
    RETURNING next_number - 1 INTO v_receipt_number;

    INSERT INTO public.gift_receipt_facts (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      donor_id,
      receipt_number,
      facts_version,
      fact_reason,
      donor_legal_name,
      donor_address,
      issuer_legal_name,
      issuer_country_code,
      issuer_tax_id,
      currency,
      gift_date,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_gift.amount,
      v_gift.amount,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$function$;
CREATE OR REPLACE FUNCTION tenant_guard.reduce_deferred_dispute(p_tenant_id uuid, p_event_id uuid, p_attempt integer)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 e record; obj jsonb; c public.gift_disputes%ROWTYPE; intake record; stage uuid; gift uuid; task uuid;
 provider_id text; provider_status text; next_state text; amount bigint; decision text; prior_state text;
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 SELECT s.id,s.provider_account_id,s.livemode,s.stripe_event_id,s.event_type,s.raw_payload,s.event_created_at,s.processing_status,
   s.process_attempts,s.processing_outcome,s.next_attempt_at INTO e FROM public.stripe_connect_events s
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Dispute unavailable' USING ERRCODE='42501'; END IF;
 IF (p_attempt=e.process_attempts AND (e.processing_outcome->>'dispute_attempt')::integer=p_attempt) IS NOT TRUE THEN
   RAISE EXCEPTION 'Dispute attempt changed' USING ERRCODE='55000';
 END IF;
 IF e.processing_status='processed' THEN RETURN e.processing_outcome; END IF;
 IF (e.processing_status='deferred' AND e.processing_outcome->>'outcome'='dispute_claimed' AND e.next_attempt_at>pg_catalog.clock_timestamp() AND e.event_type LIKE 'charge.dispute.%') IS NOT TRUE THEN
   RAISE EXCEPTION 'Dispute claim expired' USING ERRCODE='55000';
 END IF;
 decision:='applied';
 obj:=e.raw_payload#>'{data,object}'; provider_id:=obj->>'id'; provider_status:=obj->>'status';
 next_state:=CASE WHEN provider_status IN ('warning_needs_response','warning_under_review') THEN 'warning'
   WHEN provider_status IN ('warning_closed','prevented') THEN 'closed'
   WHEN provider_status IN ('needs_response','under_review') THEN 'open' WHEN provider_status IN ('lost','won') THEN provider_status END;
 task:=(e.processing_outcome->>'task_id')::uuid;
 IF (e.raw_payload->>'id'=e.stripe_event_id AND e.raw_payload->>'type'=e.event_type AND e.raw_payload->>'account'=e.provider_account_id
     AND e.raw_payload->'livemode'=pg_catalog.to_jsonb(e.livemode) AND obj->>'object'='dispute' AND provider_id ~ '^(dp|du)_[A-Za-z0-9]+$'
     AND obj->>'payment_intent' ~ '^pi_[A-Za-z0-9]+$' AND pg_catalog.jsonb_typeof(obj->'amount')='number'
     AND obj->>'amount' ~ '^[1-9][0-9]{0,14}$' AND next_state IS NOT NULL
     AND (NOT (obj?'livemode') OR obj->'livemode'=pg_catalog.to_jsonb(e.livemode))) IS NOT TRUE THEN
   decision:='needs_review';
 ELSE
   amount:=(obj->>'amount')::bigint;
   SELECT d.id,d.currency,d.amount,d.legal_entity_id INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant_id
    AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=obj->>'payment_intent';
   IF intake.id IS NULL THEN decision:='waiting_for_evidence';
   ELSIF obj->>'currency' IS DISTINCT FROM intake.currency OR amount>intake.amount THEN decision:='needs_review';
   ELSE
     SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=intake.id;
     PERFORM l.id FROM public.email_send_logs l WHERE l.tenant_id=p_tenant_id AND l.staged_gift_id=stage
       AND l.purpose IN ('receipt','updated_receipt') ORDER BY l.id FOR NO KEY UPDATE;
     PERFORM d.id FROM public.donations d WHERE d.tenant_id=p_tenant_id AND d.id=intake.id
       AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=obj->>'payment_intent' FOR NO KEY UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'Payment anchor changed' USING ERRCODE='40001'; END IF;
     PERFORM s.id FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.id=stage FOR NO KEY UPDATE;
     SELECT g.id INTO gift FROM public.posted_gifts g WHERE g.tenant_id=p_tenant_id AND g.donation_id=intake.id;
     PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(e.provider_account_id||e.livemode::text||provider_id,2681));
     SELECT d.* INTO c FROM public.gift_disputes d WHERE d.tenant_id=p_tenant_id AND d.provider_account_ref=e.provider_account_id
       AND d.livemode=e.livemode AND d.dispute_id=provider_id FOR UPDATE;
     prior_state:=c.status;
     IF c.id IS NOT NULL AND (c.donation_id<>intake.id OR c.amount_cents<>amount OR c.currency<>intake.currency) THEN decision:='needs_review';
     ELSIF c.status='won' OR (c.status='lost' AND next_state<>'won')
       OR (next_state IN ('warning','open','closed') AND e.event_created_at<c.observed_at)
       OR (c.status='open' AND provider_status LIKE 'warning_%')
       OR (c.status='closed' AND next_state='warning') THEN
       NULL;
     ELSIF c.status=next_state THEN
       UPDATE public.gift_disputes d SET observed_at=e.event_created_at,last_event_id=p_event_id
        WHERE d.tenant_id=p_tenant_id AND d.id=c.id AND d.observed_at<e.event_created_at;
     ELSIF next_state IN ('lost','won') AND stage IS NULL THEN decision:='waiting_for_evidence';
     ELSIF next_state IN ('open','lost') AND amount>private.available_dispute_cents(p_tenant_id,intake.id,provider_id,NULL,NULL) THEN
       decision:='needs_review';
     ELSE
       IF c.id IS NULL THEN
         INSERT INTO public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,amount_cents,currency,status,last_event_id,observed_at)
         VALUES(p_tenant_id,intake.id,e.provider_account_id,e.livemode,obj->>'payment_intent',provider_id,amount,intake.currency,next_state,p_event_id,e.event_created_at)
         RETURNING * INTO c;
       ELSE
         UPDATE public.gift_disputes d SET status=next_state,last_event_id=p_event_id,observed_at=greatest(c.observed_at,e.event_created_at)
          WHERE d.tenant_id=p_tenant_id AND d.id=c.id RETURNING * INTO c;
       END IF;
       IF gift IS NOT NULL AND (next_state='lost' OR (next_state='won' AND prior_state='lost' AND c.loss_posted)) THEN
         PERFORM private.book_gift_effect(p_tenant_id,gift,intake.id,provider_id,amount,NULL,'dispute',next_state='won');
         UPDATE public.gift_disputes d SET loss_posted=(next_state='lost') WHERE d.tenant_id=p_tenant_id AND d.id=c.id;
       ELSIF gift IS NULL AND (next_state='lost' OR (next_state='won' AND prior_state='lost')) THEN
         INSERT INTO public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
         VALUES(p_tenant_id,stage,intake.id,intake.legal_entity_id,'dispute_review',pg_catalog.jsonb_build_object('case_id',c.id))
         ON CONFLICT(tenant_id,staged_gift_id,reason) WHERE resolved_at IS NULL DO NOTHING;
         UPDATE public.staged_gifts s SET status='needs_review',review_reason='held' WHERE s.tenant_id=p_tenant_id AND s.id=stage AND s.status NOT IN ('posted','refunded','voided','failed');
       END IF;
     END IF;
   END IF;
 END IF;
 UPDATE public.stripe_connect_events s SET processing_status=CASE WHEN decision='applied' THEN 'processed' ELSE 'deferred' END,
   processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('outcome',decision),
   next_attempt_at=pg_catalog.clock_timestamp()+interval '30 minutes',updated_at=pg_catalog.clock_timestamp()
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
 IF decision='applied' THEN
   UPDATE public.mission_control_tasks t SET issue_type='payment_dispute' WHERE t.tenant_id=p_tenant_id AND t.id=task
     AND t.issue_type='payment_event_deferred' AND NOT EXISTS(
       SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
       WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.event_type NOT LIKE 'charge.dispute.%');
   -- Release the posting barrier on a shared task only when its other evidence
   -- has settled. Open disputes still reserve their own amount on the intake.
   UPDATE public.mission_control_tasks t SET issue_type='payment_refund_review'
    WHERE t.tenant_id=p_tenant_id AND t.id=task AND t.issue_type='payment_event_deferred'
      AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
        WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.processing_status='deferred')
      AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f
        WHERE f.tenant_id=p_tenant_id AND f.donation_id=intake.id AND (f.state='pending' OR (f.state='failed' AND gift IS NULL)));
   UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
     'Payment dispute %s. Disputed amount %s minor units (%s). Reserved %s minor units.',
     c.status,pg_catalog.to_char(c.amount_cents,'FM999,999,999,999,990'),pg_catalog.upper(c.currency),
     pg_catalog.to_char(c.reserved_cents,'FM999,999,999,999,990'))
    WHERE t.tenant_id=p_tenant_id AND t.id=task AND t.issue_type='payment_dispute' AND c.id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id WHERE l.tenant_id=p_tenant_id AND l.task_id=task
        AND l.record_type='stripe_connect_event' AND s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);
   IF stage IS NOT NULL AND gift IS NULL AND next_state IN ('closed','won') AND prior_state='open' AND c.status=next_state THEN
     PERFORM tenant_guard.auto_post_staged_gift(p_tenant_id,stage);
   END IF;
 END IF;
 RETURN pg_catalog.jsonb_build_object('outcome',decision);
END $function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
CREATE UNIQUE INDEX IF NOT EXISTS posted_refund_provider_identity ON private.posted_refund_reservations(tenant_id,donation_id,refund_id) WHERE refund_id IS NOT NULL;
CREATE OR REPLACE FUNCTION private.release_unsent_posted_refund() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 UPDATE private.posted_refund_reservations r SET state='released' WHERE r.tenant_id=NEW.tenant_id AND r.operation_id=NEW.id
   AND r.state='held' AND r.refund_id IS NULL;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.release_unsent_posted_refund() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER release_unsent_posted_refund AFTER UPDATE OF status ON public.donation_saga_outbox
 FOR EACH ROW WHEN (NEW.request_kind='refund' AND NEW.status IN ('refused','dead_letter','abandoned') AND NOT NEW.outcome_unknown)
 EXECUTE FUNCTION private.release_unsent_posted_refund();
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.claim_provider_operation(p_tenant_id uuid, p_operation_id uuid, p_lease_seconds integer)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_op RECORD;
  v_found BOOLEAN;
  v_now TIMESTAMPTZ;
  v_lease TIMESTAMPTZ;
  v_case_id UUID;
  v_task_id UUID;
  v_binding_status TEXT;
  v_tenant_status TEXT;
  v_donation_id UUID;
  v_claimed RECORD;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (p_lease_seconds BETWEEN 5 AND 900) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_out_of_range'
      USING ERRCODE = '22023',
            DETAIL = 'A lease is 5 to 900 seconds.';
  END IF;

  SELECT o.donation_id
    INTO v_donation_id
    FROM public.donation_saga_outbox AS o
   WHERE o.id = p_operation_id
     AND o.kind = 'provider_request';

  IF FOUND THEN
    v_tenant_status := private.share_lock_tenant(p_tenant_id);
    SELECT b.status
      INTO v_binding_status
      FROM public.donations AS d
      JOIN public.payment_account_bindings AS b
        ON b.tenant_id = d.tenant_id
       AND b.id = d.payment_account_binding_id
     WHERE d.id = v_donation_id
       FOR SHARE OF b;
  END IF;

  PERFORM d.id FROM public.donation_saga_outbox o JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_operation_id AND o.request_kind='refund' FOR NO KEY UPDATE OF d;
  SELECT o.id, o.tenant_id, o.donation_id, o.status, o.attempt_count, o.max_attempts,
         o.next_attempt_at, o.lease_expires_at, o.first_sent_at, o.send_deadline,
         o.outcome_unknown, o.request_kind, o.provider_account_ref, o.livemode,
         o.idempotency_key, o.request_params, o.request_digest
    INTO v_op
    FROM public.donation_saga_outbox AS o
   WHERE o.id = p_operation_id
     AND o.kind = 'provider_request'
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No provider request with this id in the entered tenant.';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_op.status IN ('linked', 'refused', 'dead_letter', 'adopted', 'abandoned') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'closed',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'status', v_op.status
    );
  END IF;

  IF v_op.status = 'parked' THEN
    SELECT c.id
      INTO v_case_id
      FROM public.payment_repair_cases AS c
     WHERE c.tenant_id = v_op.tenant_id
       AND c.operation_id = v_op.id
       AND c.resolved_at IS NULL;
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'parked',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'case_id', v_case_id
    );
  END IF;

  IF v_op.status = 'sending' AND v_op.lease_expires_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'held',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'attempt', v_op.attempt_count,
      'lease_expires_at', v_op.lease_expires_at
    );
  END IF;

  IF v_op.status IN ('queued', 'retry_wait') AND v_op.next_attempt_at > v_now THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'not_due',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'next_attempt_at', v_op.next_attempt_at
    );
  END IF;

  v_lease := v_now + pg_catalog.make_interval(secs => p_lease_seconds);

  IF (v_op.first_sent_at IS NOT NULL AND v_lease > v_op.send_deadline)
     OR v_op.attempt_count >= v_op.max_attempts THEN
    IF v_op.status = 'sending' OR v_op.outcome_unknown THEN
      v_case_id := tenant_guard.money_park_operation(
        v_op.id,
        CASE WHEN v_op.attempt_count >= v_op.max_attempts THEN 'attempts_exhausted' ELSE 'window_passed' END,
        NULL
      );
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'parked',
        'operation_id', v_op.id,
        'tenant_id', tenant_guard.current_tenant_id(),
        'case_id', v_case_id
      );
    END IF;

    UPDATE public.donation_saga_outbox
       SET status = 'dead_letter',
           updated_at = v_now
     WHERE id = v_op.id;

    INSERT INTO public.mission_control_tasks (
      tenant_id,
      title,
      description,
      status,
      urgency,
      source_module,
      issue_type,
      created_by_kind
    )
    VALUES (
      v_op.tenant_id,
      'Payment request dead-lettered',
      pg_catalog.format(
        'Provider request %s (key %s, account %s, livemode %s) was never performed and has no retry left after attempt %s of %s (%s).',
        v_op.id, v_op.idempotency_key, v_op.provider_account_ref, v_op.livemode,
        v_op.attempt_count, v_op.max_attempts,
        CASE WHEN v_op.attempt_count >= v_op.max_attempts THEN 'attempts_exhausted' ELSE 'window_passed' END
      ),
      'open',
      'high',
      'payments',
      'provider_request_dead_letter',
      'system'
    )
    RETURNING id INTO v_task_id;

    INSERT INTO public.mission_control_task_links (
      tenant_id,
      task_id,
      record_type,
      record_id,
      relationship,
      metadata
    )
    VALUES (
      v_op.tenant_id,
      v_task_id,
      'donation_saga_outbox',
      v_op.id::TEXT,
      'provider_request_dead_letter',
      pg_catalog.jsonb_build_object(
        'donation_id', v_op.donation_id,
        'attempt', v_op.attempt_count,
        'reason', CASE WHEN v_op.attempt_count >= v_op.max_attempts THEN 'attempts_exhausted' ELSE 'window_passed' END
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'dead_letter',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'task_id', v_task_id
    );
  END IF;

  IF v_op.request_kind = 'create_payment' AND v_tenant_status IS DISTINCT FROM 'active' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'organization_inactive',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'organization_status', v_tenant_status
    );
  END IF;

  IF v_binding_status IS DISTINCT FROM 'active' AND (v_op.request_kind='refund' AND v_binding_status='restricted') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'binding_inactive',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'binding_status', v_binding_status
    );
  END IF;

  UPDATE public.donation_saga_outbox
     SET status = 'sending',
         attempt_count = attempt_count + 1,
         lease_expires_at = v_lease,
         updated_at = v_now
   WHERE id = v_op.id
  RETURNING attempt_count, lease_expires_at, send_deadline
    INTO v_claimed;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'claimed',
    'operation_id', v_op.id,
    'tenant_id', tenant_guard.current_tenant_id(),
    'attempt', v_claimed.attempt_count,
    'lease_expires_at', v_claimed.lease_expires_at,
    'send_deadline', v_claimed.send_deadline,
    'request_kind', v_op.request_kind,
    'idempotency_key', v_op.idempotency_key,
    'request', v_op.request_params,
    'request_digest', v_op.request_digest,
    'provider_account', v_op.provider_account_ref,
    'livemode', v_op.livemode
  );
END;
$function$;
CREATE OR REPLACE FUNCTION tenant_guard.record_provider_operation_result(p_tenant_id uuid, p_operation_id uuid, p_attempt integer, p_result jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_op RECORD;
  v_found BOOLEAN;
  v_now TIMESTAMPTZ;
  v_result TEXT;
  v_object TEXT;
  v_error TEXT;
  v_delay INTEGER;
  v_unknown BOOLEAN;
  v_next TIMESTAMPTZ;
  v_intake_ref TEXT;
  v_case_id UUID;
  v_task_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (
    pg_catalog.jsonb_typeof(p_result) = 'object'
    AND (p_result - ARRAY['result', 'provider_object_id', 'retry_delay_seconds', 'error_code']) = '{}'::JSONB
    AND pg_catalog.jsonb_typeof(p_result -> 'result') = 'string'
    AND (p_result ->> 'result') IN ('succeeded', 'refused', 'not_performed', 'unknown')
    AND (p_result ? 'provider_object_id') = ((p_result ->> 'result') = 'succeeded')
    AND (
      NOT (p_result ? 'provider_object_id')
      OR (pg_catalog.jsonb_typeof(p_result -> 'provider_object_id') = 'string'
          AND (p_result ->> 'provider_object_id') ~ '^(pi|re)_[A-Za-z0-9]+$')
    )
    AND (p_result ? 'retry_delay_seconds') = ((p_result ->> 'result') IN ('not_performed', 'unknown'))
    AND (
      NOT (p_result ? 'retry_delay_seconds')
      OR (pg_catalog.jsonb_typeof(p_result -> 'retry_delay_seconds') = 'number'
          AND CASE
                WHEN (p_result ->> 'retry_delay_seconds') ~ '^[0-9]{1,4}$'
                  THEN (p_result ->> 'retry_delay_seconds')::INTEGER BETWEEN 30 AND 3600
                ELSE false
              END)
    )
    AND (
      NOT (p_result ? 'error_code')
      OR ((p_result ->> 'result') <> 'succeeded'
          AND pg_catalog.jsonb_typeof(p_result -> 'error_code') = 'string'
          AND (p_result ->> 'error_code') ~ '^[a-z][a-z0-9_]{0,63}$')
    )
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'bad_result'
      USING ERRCODE = '22023',
            DETAIL = 'A result is an object with result, and provider_object_id, retry_delay_seconds or error_code as its kind allows.';
  END IF;

  -- Match the reducer's intake-before-operation order and hold the frozen binding first.
  PERFORM b.id FROM public.donation_saga_outbox o
   JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
   JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
   WHERE o.id=p_operation_id AND o.tenant_id=p_tenant_id AND o.request_kind='refund' FOR SHARE OF b;
  PERFORM d.id FROM public.donation_saga_outbox o JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
   WHERE o.id=p_operation_id AND o.tenant_id=p_tenant_id AND o.request_kind='refund' FOR NO KEY UPDATE OF d;
  SELECT o.id, o.tenant_id, o.donation_id, o.status, o.attempt_count, o.max_attempts,
         o.lease_expires_at, o.send_deadline, o.outcome_unknown, o.provider_object_id,
         o.idempotency_key, o.provider_account_ref, o.livemode,o.request_kind
    INTO v_op
    FROM public.donation_saga_outbox AS o
   WHERE o.id = p_operation_id
     AND o.kind = 'provider_request'
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No provider request with this id in the entered tenant.';
  END IF;

  v_now := pg_catalog.clock_timestamp();
  v_result := p_result ->> 'result';
  v_object := p_result ->> 'provider_object_id';
  v_error := p_result ->> 'error_code';

  IF v_result='succeeded' AND ((v_op.request_kind='refund') IS DISTINCT FROM (v_object ~ '^re_')) THEN
    RAISE EXCEPTION 'Result object has the wrong kind' USING ERRCODE='22023'; END IF;
  IF p_attempt IS DISTINCT FROM v_op.attempt_count THEN
    RAISE EXCEPTION 'stale_attempt'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format('Attempt %s is not the current attempt %s.', p_attempt, v_op.attempt_count);
  END IF;

  IF v_op.status = 'linked'
     AND v_result = 'succeeded'
     AND v_op.provider_object_id = v_object THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_linked',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'attempt', v_op.attempt_count,
      'provider_object_id', v_op.provider_object_id
    );
  END IF;

  IF (v_op.status = 'sending' AND v_op.lease_expires_at > v_now) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost'
      USING ERRCODE = '55000',
            DETAIL = 'The attempt no longer holds a live lease.';
  END IF;

  IF v_result='succeeded' AND v_op.request_kind='refund' THEN
    UPDATE private.posted_refund_reservations r SET refund_id=v_object WHERE r.tenant_id=p_tenant_id AND r.operation_id=p_operation_id
       AND r.state='held' AND (r.refund_id IS NULL OR r.refund_id=v_object);
    IF NOT FOUND THEN RAISE EXCEPTION 'Refund identity changed' USING ERRCODE='23514'; END IF;
    UPDATE public.donation_saga_outbox SET status='linked',provider_object_id=v_object,outcome_unknown=false,
       lease_expires_at=NULL,updated_at=v_now WHERE tenant_id=p_tenant_id AND id=p_operation_id;
    RETURN pg_catalog.jsonb_build_object('outcome','linked','operation_id',p_operation_id,'tenant_id',p_tenant_id,
      'attempt',p_attempt,'provider_object_id',v_object,'donation_id',v_op.donation_id);
  END IF;

  IF v_result = 'succeeded' THEN
    SELECT d.stripe_payment_intent_id
      INTO v_intake_ref
      FROM public.donations AS d
     WHERE d.id = v_op.donation_id
       FOR NO KEY UPDATE;

    IF (v_intake_ref IS NULL OR v_intake_ref = v_object) IS NOT TRUE THEN
      RAISE EXCEPTION 'intake_names_another_object'
        USING ERRCODE = '23514',
              DETAIL = 'The intake already names another payment object.';
    END IF;

    UPDATE public.donation_saga_outbox
       SET status = 'linked',
           provider_object_id = v_object,
           outcome_unknown = false,
           lease_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_op.id;

    IF v_intake_ref IS NULL THEN
      UPDATE public.donations
         SET stripe_payment_intent_id = v_object,
             updated_at = v_now
       WHERE id = v_op.donation_id;
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'linked',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'attempt', v_op.attempt_count,
      'provider_object_id', v_object,
      'donation_id', v_op.donation_id
    );
  END IF;

  IF v_result = 'refused' THEN
    UPDATE public.donation_saga_outbox
       SET status = 'refused',
           outcome_unknown = false,
           last_error_code = COALESCE(v_error, 'refused'),
           lease_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_op.id;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'attempt', v_op.attempt_count
    );
  END IF;

  v_delay := (p_result ->> 'retry_delay_seconds')::INTEGER;
  v_unknown := v_op.outcome_unknown OR v_result = 'unknown';
  v_next := v_now + pg_catalog.make_interval(secs => v_delay);

  IF v_op.attempt_count < v_op.max_attempts
     AND v_next + interval '900 seconds' <= v_op.send_deadline THEN
    UPDATE public.donation_saga_outbox
       SET status = 'retry_wait',
           next_attempt_at = v_next,
           outcome_unknown = v_unknown,
           last_error_code = COALESCE(v_error, last_error_code),
           lease_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_op.id;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'retry_scheduled',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'attempt', v_op.attempt_count,
      'next_attempt_at', v_next
    );
  END IF;

  IF v_unknown THEN
    v_case_id := tenant_guard.money_park_operation(
      v_op.id,
      CASE WHEN v_op.attempt_count >= v_op.max_attempts THEN 'attempts_exhausted' ELSE 'window_passed' END,
      v_error
    );
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'parked',
      'operation_id', v_op.id,
      'tenant_id', tenant_guard.current_tenant_id(),
      'attempt', v_op.attempt_count,
      'case_id', v_case_id
    );
  END IF;

  UPDATE public.donation_saga_outbox
     SET status = 'dead_letter',
         last_error_code = COALESCE(v_error, last_error_code),
         lease_expires_at = NULL,
         updated_at = v_now
   WHERE id = v_op.id;

  INSERT INTO public.mission_control_tasks (
    tenant_id,
    title,
    description,
    status,
    urgency,
    source_module,
    issue_type,
    created_by_kind
  )
  VALUES (
    v_op.tenant_id,
    'Payment request dead-lettered',
    pg_catalog.format(
      'Provider request %s (key %s, account %s, livemode %s) was never performed and has no retry left after attempt %s of %s (%s, %s).',
      v_op.id, v_op.idempotency_key, v_op.provider_account_ref, v_op.livemode,
      v_op.attempt_count, v_op.max_attempts,
      CASE WHEN v_op.attempt_count >= v_op.max_attempts THEN 'attempts_exhausted' ELSE 'window_passed' END,
      COALESCE(v_error, 'no_error_code')
    ),
    'open',
    'high',
    'payments',
    'provider_request_dead_letter',
    'system'
  )
  RETURNING id INTO v_task_id;

  INSERT INTO public.mission_control_task_links (
    tenant_id,
    task_id,
    record_type,
    record_id,
    relationship,
    metadata
  )
  VALUES (
    v_op.tenant_id,
    v_task_id,
    'donation_saga_outbox',
    v_op.id::TEXT,
    'provider_request_dead_letter',
    pg_catalog.jsonb_build_object(
      'donation_id', v_op.donation_id,
      'attempt', v_op.attempt_count,
      'reason', CASE WHEN v_op.attempt_count >= v_op.max_attempts THEN 'attempts_exhausted' ELSE 'window_passed' END,
      'error_code', v_error
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'dead_letter',
    'operation_id', v_op.id,
    'tenant_id', tenant_guard.current_tenant_id(),
    'attempt', v_op.attempt_count,
    'task_id', v_task_id
  );
END;
$function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
-- Resolve the private eligibility predicate at installation. The worker needs
-- EXECUTE on that predicate, while the private namespace stays closed.
CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
BEGIN ATOMIC
  (SELECT 'dispute_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
    WHERE pg_catalog.has_function_privilege('service_role','public.claim_deferred_dispute(uuid)','EXECUTE')
      AND e.processing_status='deferred' AND e.event_type LIKE 'charge.dispute.%'
      AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
      AND (NOT coalesce(e.processing_outcome ? 'dispute_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
    ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT 'refund_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
   WHERE e.processing_status='deferred' AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
    AND pg_catalog.has_function_privilege('service_role','public.claim_deferred_refund(uuid)','EXECUTE')
    AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
    AND (NOT COALESCE(e.processing_outcome ? 'refund_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
   ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN o.request_kind='refund' THEN 'refund_operation' ELSE 'operation' END, o.id, o.tenant_id, o.request_kind
     FROM public.donation_saga_outbox AS o
    WHERE o.kind = 'provider_request'
      AND ((o.status = 'queued' AND o.next_attempt_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (o.status = 'retry_wait' AND o.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (o.status = 'sending' AND o.lease_expires_at < pg_catalog.clock_timestamp()))
      AND (
        o.attempt_count >= o.max_attempts
        OR (o.first_sent_at IS NOT NULL
            AND o.send_deadline <= pg_catalog.clock_timestamp() + INTERVAL '900 seconds')
        OR ((o.request_kind <> 'create_payment'
             OR EXISTS (
               SELECT 1
                 FROM public.tenants AS t
                WHERE t.id = o.tenant_id
                  AND t.status = 'active'
             ))
            AND EXISTS (
              SELECT 1
                FROM public.donations AS d
                JOIN public.payment_account_bindings AS b
                  ON b.tenant_id = d.tenant_id
                 AND b.id = d.payment_account_binding_id
               WHERE d.tenant_id = o.tenant_id
                 AND d.id = o.donation_id
                 AND (b.status='active' OR (o.request_kind='refund' AND b.status='restricted'))
            ))
      )
    ORDER BY o.next_attempt_at, o.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'unpaid'::TEXT, d.id, d.tenant_id, NULL::TEXT
     FROM public.donations AS d
    WHERE d.intake_format = 'line_based'
      AND d.status IN ('pending', 'failed')
      AND d.created_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days'
    ORDER BY d.created_at, d.id
    LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'v2.core.account%' THEN 'account_event' ELSE 'payment_event' END,
          e.id,
          e.tenant_id,
          CASE WHEN e.event_type LIKE 'v2.core.account%'
               THEN e.event_type || '|' || e.provider_account_id
               ELSE e.event_type END
     FROM public.stripe_connect_events AS e
    WHERE e.tenant_id IS NOT NULL
      AND ((e.processing_status = 'received' AND e.received_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (e.processing_status = 'failed' AND e.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (e.processing_status = 'processing' AND e.lease_expires_at < pg_catalog.clock_timestamp()))
    ORDER BY e.received_at, e.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'auto_post'::TEXT, g.id, g.tenant_id, NULL::TEXT
     FROM public.staged_gifts AS g
     JOIN public.contribution_approval_policies AS cp
       ON cp.tenant_id = g.tenant_id
      AND cp.auto_posting_enabled
     JOIN public.donations AS d
       ON d.tenant_id = g.tenant_id
      AND d.id = g.donation_id
    WHERE NOT EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.status='open')
      AND g.intake_format = 'line_based'
      AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed')
      AND g.donor_id IS NOT NULL
      AND d.status = 'completed'
      AND (COALESCE(d.refund_amount,0)=0 OR private.preposted_refund_matches(d.tenant_id,d.id))
      AND EXISTS (
        SELECT 1
          FROM public.tenants AS t
         WHERE t.id = g.tenant_id
           AND t.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = g.tenant_id
           AND (p.staged_gift_id = g.id OR p.donation_id = g.donation_id)
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = g.tenant_id
           AND h.staged_gift_id = g.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.contribution_refund_attempts AS r
         WHERE r.tenant_id = g.tenant_id
           AND r.donation_id = g.donation_id
           AND (
             r.state = 'claimed'
             OR (
               r.state = 'finalized'
               AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled')
               AND NOT (coalesce(r.provider_outcome->>'status','') IN ('local_update_failed','succeeded')
                 AND private.preposted_attempt_matches(r.tenant_id,r.donation_id,r.provider_reference_id,r.requested_amount))
             )
           )
      )
      AND NOT (
        d.stripe_payment_intent_id IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = g.tenant_id
             AND e.processing_status NOT IN ('processed', 'ignored')
             AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode
             AND (
               e.event_type LIKE 'charge.refund%'
               OR e.event_type LIKE 'refund.%'
               OR e.event_type LIKE 'charge.dispute.%'
             )
             AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
        )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.mission_control_task_links AS l
          JOIN public.mission_control_tasks AS mt
            ON mt.id = l.task_id
           AND mt.tenant_id = l.tenant_id
         WHERE l.tenant_id = g.tenant_id
           AND l.record_type = 'donation'
           AND l.record_id = g.donation_id::TEXT
           AND mt.issue_type = 'payment_event_deferred'
           AND mt.status NOT IN ('resolved', 'closed', 'completed')
      )
      AND g.amount = (
        SELECT pg_catalog.sum(a.amount)
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = g.tenant_id
           AND a.staged_gift_id = g.id
      )
    ORDER BY g.created_at, g.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'account'::TEXT, a.id, a.tenant_id, a.provider_account_id
     FROM public.payment_provider_accounts AS a
     JOIN public.payment_account_bindings AS b
       ON b.tenant_id = a.tenant_id
      AND b.legal_entity_id = a.legal_entity_id
      AND b.provider_account_ref = a.provider_account_id
      AND b.livemode = a.livemode
    WHERE a.livemode = false
      AND b.status IN ('pending', 'active', 'restricted')
    ORDER BY a.reconciled_at NULLS FIRST, a.id
    LIMIT p_limit);
END;
CREATE OR REPLACE FUNCTION private.apply_refund_evidence(p_tenant uuid, p_event uuid, p_object jsonb, p_donation uuid, p_pi text,p_named jsonb)
 RETURNS text
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
 d RECORD; e RECORD; r private.gift_refunds%ROWTYPE; refund text:=p_object->>'id';
 status text:=p_object->>'status'; amount bigint; delta bigint; stage uuid; gift uuid; total bigint; prior_state text; recorded bigint; staff_amount bigint; cash record; listed boolean;
BEGIN
 SELECT s.provider_account_id,s.livemode,s.event_created_at,s.event_type INTO STRICT e
 FROM public.stripe_connect_events s WHERE s.id=p_event AND s.tenant_id=p_tenant;
 SELECT v.amount,v.currency,v.status,v.refund_amount,v.intake_format,v.stripe_refund_ids INTO STRICT d FROM public.donations v
 WHERE v.tenant_id=p_tenant AND v.id=p_donation AND v.provider_account_ref=e.provider_account_id AND v.livemode=e.livemode
 AND v.stripe_payment_intent_id=p_pi FOR NO KEY UPDATE;
 IF ((e.event_type<>'refund.failed' OR status='failed') AND p_object->>'object'='refund' AND refund ~ '^re_[A-Za-z0-9]+$' AND p_object->>'currency'=d.currency
     AND p_object->>'amount' ~ '^[1-9][0-9]{0,14}$' AND status IN ('pending','requires_action','succeeded','failed','canceled')
     AND (NOT (p_object?'payment_intent') OR p_object->>'payment_intent'=p_pi)
     AND (NOT (p_object?'livemode') OR p_object->'livemode'=pg_catalog.to_jsonb(e.livemode))) IS NOT TRUE THEN
   RETURN 'needs_review';
 END IF;
 amount:=(p_object->>'amount')::bigint;
 SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=p_tenant AND s.donation_id=p_donation;
 SELECT p.id INTO gift FROM public.posted_gifts p WHERE p.tenant_id=p_tenant AND p.donation_id=p_donation;
 IF d.intake_format='line_based' AND stage IS NULL THEN RETURN 'waiting_for_payment'; END IF;
 SELECT f.* INTO r FROM private.gift_refunds f WHERE f.tenant_id=p_tenant AND f.account=e.provider_account_id AND f.livemode=e.livemode AND f.refund_id=refund FOR UPDATE;
 IF FOUND AND (r.donation_id<>p_donation OR r.currency<>d.currency OR r.amount<>amount) THEN RETURN 'needs_review'; END IF;
 IF gift IS NULL THEN
   -- The worker may see the signed refund before the staff call has its ID.
   -- Wait for that identity instead of treating an anonymous claim as a second refund.
   IF status='succeeded' AND EXISTS(SELECT 1 FROM public.contribution_refund_attempts a
     WHERE a.tenant_id=p_tenant AND a.donation_id=p_donation AND a.state='claimed' AND a.provider_reference_id IS NULL) THEN
     RETURN 'waiting_for_payment';
   END IF;
   SELECT max(a.requested_amount) INTO staff_amount FROM public.contribution_refund_attempts a
   WHERE a.tenant_id=p_tenant AND a.donation_id=p_donation AND a.provider_reference_id=refund
     AND a.state='finalized' AND a.provider_outcome->>'status' IN ('succeeded','local_update_failed');
   IF staff_amount IS NOT NULL AND staff_amount<>amount THEN RETURN 'needs_review'; END IF;
   SELECT * INTO STRICT cash FROM private.unposted_refund_cash(p_tenant,p_donation,NULL,NULL);
   listed:=coalesce(refund=ANY(d.stripe_refund_ids),false);
   IF cash.unidentified>0 AND NOT listed AND r.refund_id IS NULL AND status IN ('pending','requires_action','succeeded') THEN
     UPDATE public.stripe_connect_events evidence SET processing_outcome=evidence.processing_outcome||jsonb_build_object('unidentified_refund',refund)
       WHERE evidence.tenant_id=p_tenant AND evidence.id=p_event;
     RETURN 'needs_review';
   END IF;
 END IF;
 IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN RETURN 'already_recorded'; END IF;
 SELECT CASE WHEN status='succeeded' AND d.refund_amount>=amount AND EXISTS(
   SELECT 1 FROM public.contribution_refund_attempts a JOIN public.donations v ON v.tenant_id=a.tenant_id AND v.id=a.donation_id
   WHERE a.tenant_id=p_tenant AND a.donation_id=p_donation AND a.state='finalized' AND a.provider_outcome->>'status'='local_update_failed'
     AND a.provider_reference_id=refund AND a.requested_amount=(p_object->>'amount')::bigint AND refund=ANY(v.stripe_refund_ids)
 ) THEN amount ELSE 0 END INTO recorded;
 IF gift IS NULL AND status='succeeded' AND listed THEN
   recorded:=least(amount,coalesce(d.refund_amount,0),CASE WHEN staff_amount=amount THEN amount ELSE cash.unidentified END);
 END IF;
 IF status IN ('pending','requires_action','succeeded')
    AND amount>private.available_dispute_cents(p_tenant,p_donation,NULL,refund,NULL)+(CASE WHEN gift IS NULL AND staff_amount IS NULL THEN coalesce(recorded,0) ELSE 0 END) THEN RETURN 'needs_review'; END IF;
 prior_state:=r.state;
 IF r.refund_id IS NULL THEN
   INSERT INTO private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state,first_event_id,last_event_id,named_lines)
   VALUES(p_tenant,p_donation,e.provider_account_id,e.livemode,refund,amount,d.currency,'pending',p_event,p_event,p_named) RETURNING * INTO r;
 END IF;
 IF status IN ('pending','requires_action') THEN RETURN 'pending'; END IF;
 delta:=CASE WHEN status='succeeded' THEN amount WHEN prior_state='confirmed' THEN -amount ELSE 0 END;
 IF delta>0 AND delta + GREATEST(COALESCE(d.refund_amount,0)-recorded,COALESCE((SELECT sum(f.amount) FROM private.gift_refunds f
   WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.state='confirmed' AND NOT f.posted),0))>d.amount THEN RETURN 'needs_review'; END IF;
 IF gift IS NOT NULL AND delta>0 THEN
   -- Validate stored named lines and the corrected balance before changing the refund.
   BEGIN
     PERFORM a.line_id FROM private.refund_allocations(p_tenant,gift,amount,r.named_lines) a;
   EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation OR numeric_value_out_of_range THEN
     RETURN 'needs_review';
   END;
 END IF;
 UPDATE private.gift_refunds f SET state=CASE WHEN status='succeeded' THEN 'confirmed' ELSE 'failed' END,last_event_id=p_event
 WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
 IF delta=0 THEN RETURN 'failed'; END IF;
 IF gift IS NOT NULL THEN
   PERFORM private.book_gift_refund(p_tenant,gift,r,delta<0);
 END IF;
 IF gift IS NOT NULL OR d.intake_format<>'line_based' THEN
   total:=COALESCE(d.refund_amount,0)+delta-recorded;
   UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END,
     status=CASE WHEN v.intake_format='line_based' THEN v.status WHEN total=v.amount THEN 'refunded' WHEN v.status='refunded' THEN 'completed' ELSE v.status END
   WHERE v.tenant_id=p_tenant AND v.id=p_donation;
   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
 ELSE
   SELECT greatest(0,coalesce(d.refund_amount,0)+delta-recorded,c.confirmed) INTO total
   FROM private.unposted_refund_cash(p_tenant,p_donation,NULL,NULL) c;
   IF total=d.amount OR EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.id=stage AND s.tenant_id=p_tenant AND s.status='refunded') THEN
     UPDATE public.staged_gifts s SET status=CASE WHEN total=d.amount THEN 'refunded' ELSE 'needs_review' END,
       review_reason=CASE WHEN total<>d.amount THEN 'Refund failed after confirmation' ELSE s.review_reason END
      WHERE s.tenant_id=p_tenant AND s.id=stage;
   END IF;
   IF total=d.amount OR delta<0 OR COALESCE(d.refund_amount,0)>0 THEN
     UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END
      WHERE v.tenant_id=p_tenant AND v.id=p_donation;
   END IF;
 END IF;
 RETURN CASE WHEN delta<0 THEN 'reinstated' ELSE 'confirmed' END;
END $function$;
REVOKE ALL ON FUNCTION private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb) TO tenant_guard;
-- A signed refund names the operation that staff could not resolve. Keep the
-- event and refund IDs as machine provenance while human decisions retain both actors.
ALTER TABLE public.payment_repair_cases
 DROP CONSTRAINT payment_repair_cases_resolution_value_check,
 ADD CONSTRAINT payment_repair_cases_resolution_value_check
   CHECK (resolution IN ('adopted','abandoned','retried','provider_linked')) NOT VALID,
 DROP CONSTRAINT payment_repair_cases_resolution_complete_check,
 ADD CONSTRAINT payment_repair_cases_resolution_complete_check CHECK ((
   (resolution IS NULL AND resolution_reason IS NULL AND resolved_by IS NULL
     AND resolved_assignment_id IS NULL AND resolved_at IS NULL AND resolution_details IS NULL)
   OR (resolution IN ('adopted','abandoned','retried') AND resolution_reason IS NOT NULL
     AND resolved_by IS NOT NULL AND resolved_assignment_id IS NOT NULL
     AND resolved_at IS NOT NULL AND resolution_details IS NOT NULL)
   OR (resolution='provider_linked' AND resolution_reason IS NOT NULL
     AND resolved_by IS NULL AND resolved_assignment_id IS NULL AND resolved_at IS NOT NULL
     AND jsonb_typeof(resolution_details)='object'
     AND (resolution_details->>'event_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND (resolution_details->>'refund_id') ~ '^re_[A-Za-z0-9]+$')
 ) IS TRUE) NOT VALID;
ALTER TABLE public.payment_repair_cases VALIDATE CONSTRAINT payment_repair_cases_resolution_value_check;
ALTER TABLE public.payment_repair_cases VALIDATE CONSTRAINT payment_repair_cases_resolution_complete_check;

CREATE OR REPLACE FUNCTION private.apply_signed_refund(p_tenant uuid,p_event uuid,p_object jsonb,p_donation uuid,p_pi text)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE r record; result text; canonical text; reference text:=p_object->>'id'; metadata jsonb:=p_object->'metadata';
BEGIN
 -- The deferred reducer holds the intake lock. Match the frozen operation or its reported provider ID.
 SELECT v.operation_id,v.refund_id,v.allocations,v.amount,v.state,o.request_params,o.currency,o.first_sent_at
 INTO r FROM private.posted_refund_reservations v JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
 JOIN public.stripe_connect_events e ON e.tenant_id=v.tenant_id AND e.id=p_event AND e.provider_account_id=o.provider_account_ref AND e.livemode=o.livemode
 WHERE v.tenant_id=p_tenant AND v.donation_id=p_donation AND (v.refund_id=reference OR o.id::text=metadata->>'asym_operation')
 FOR NO KEY UPDATE OF o,v;
 IF NOT FOUND THEN
   IF metadata?'asym_operation' THEN RETURN 'needs_review'; END IF;
   -- Embedded charge refunds may omit metadata. Do not spend a different
   -- allocation or infer identity from an amount while a matching send is outstanding.
   IF EXISTS(SELECT 1 FROM private.posted_refund_reservations v JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
     WHERE v.tenant_id=p_tenant AND v.donation_id=p_donation AND v.state='held' AND v.refund_id IS NULL
       AND o.first_sent_at IS NOT NULL AND o.request_params->>'payment_intent'=p_pi AND o.currency=p_object->>'currency'
       AND to_jsonb(v.amount)=p_object->'amount') THEN RETURN 'waiting_for_payment'; END IF;
   RETURN private.apply_refund_evidence(p_tenant,p_event,p_object,p_donation,p_pi,NULL);
 END IF;
 IF r.first_sent_at IS NULL OR r.request_params->>'payment_intent' IS DISTINCT FROM p_pi OR r.currency IS DISTINCT FROM p_object->>'currency'
   OR to_jsonb(r.amount) IS DISTINCT FROM p_object->'amount' OR (r.refund_id IS NOT NULL AND r.refund_id<>reference)
   OR (metadata?'asym_operation' AND (metadata->>'asym_operation' IS DISTINCT FROM r.operation_id::text OR metadata->>'asym_intake' IS DISTINCT FROM p_donation::text))
   OR reference IS NULL OR reference !~ '^re_[A-Za-z0-9]+$' THEN RETURN 'needs_review'; END IF;
 BEGIN
   -- Release this request's own line reservation for validation and booking. A refusal rolls the entire block back.
   UPDATE private.posted_refund_reservations SET refund_id=reference,state='confirmed' WHERE tenant_id=p_tenant AND operation_id=r.operation_id;
   result:=private.apply_refund_evidence(p_tenant,p_event,p_object,p_donation,p_pi,r.allocations);
   IF result NOT IN ('confirmed','reinstated','already_recorded','failed','pending') THEN RAISE EXCEPTION USING ERRCODE='P7001'; END IF;
   SELECT f.state INTO STRICT canonical FROM private.gift_refunds f WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.refund_id=reference;
   UPDATE private.posted_refund_reservations SET state=CASE canonical WHEN 'confirmed' THEN 'confirmed' WHEN 'failed' THEN 'released' ELSE 'held' END
    WHERE tenant_id=p_tenant AND operation_id=r.operation_id;
   UPDATE public.donation_saga_outbox SET status='linked',provider_object_id=reference,outcome_unknown=false,lease_expires_at=NULL,updated_at=clock_timestamp()
    WHERE tenant_id=p_tenant AND id=r.operation_id AND status<>'linked';
   UPDATE public.payment_repair_cases SET resolution='provider_linked',resolution_reason='Linked by signed refund evidence',
     resolved_at=clock_timestamp(),resolution_details=jsonb_build_object('event_id',p_event,'refund_id',reference)
    WHERE tenant_id=p_tenant AND donation_id=p_donation AND operation_id=r.operation_id AND resolved_at IS NULL;
 EXCEPTION WHEN SQLSTATE 'P7001' THEN RETURN result;
 END;
 RETURN result;
END $$;
CREATE TABLE IF NOT EXISTS private.posted_item_commands(
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,command_id uuid NOT NULL,actor_id uuid NOT NULL,
 assignment_id uuid NOT NULL,posted_gift_id uuid NOT NULL,digest bytea NOT NULL,result jsonb NOT NULL,
 PRIMARY KEY(tenant_id,command_id),FOREIGN KEY(tenant_id,posted_gift_id) REFERENCES public.posted_gifts(tenant_id,id));
ALTER TABLE private.posted_item_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.posted_item_commands FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS guard_item_identity ON private.posted_item_commands;
CREATE POLICY guard_item_identity ON private.posted_item_commands TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.posted_item_commands FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.posted_item_commands TO tenant_guard;
UPDATE public.contribution_correction_requests r SET payload=r.payload||jsonb_build_object('lineId',l.line_id)
 FROM (SELECT pl.tenant_id,pl.posted_gift_id,(array_agg(pl.id))[1] AS line_id
       FROM public.posted_gift_lines pl WHERE NOT pl.is_fee_cover GROUP BY pl.tenant_id,pl.posted_gift_id HAVING count(*)=1) l
 WHERE r.tenant_id=l.tenant_id AND r.posted_gift_id=l.posted_gift_id AND r.status='decision_pending'
   AND r.action_type IN ('designation_correction','fund_correction') AND NOT r.payload?'lineId';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE OR REPLACE FUNCTION tenant_guard.apply_posted_gift_item(p_tenant_id uuid,p_gift_id uuid,p_command uuid,p_action text,p_proposal jsonb,p_revision integer,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE ctx tenant_guard.command_context; saved record; reason text; digest bytea; result jsonb; required boolean; caps text[];
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant_id,'admin.gifts.manage');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'admin.gifts.manage');
 reason:=private.confirm_contribution_change(p_reason,p_confirmed);
 IF p_command IS NULL OR p_action IS NULL OR p_action NOT IN ('refund','amount_correction','fund_correction','designation_correction','imported_void','anonymity_correction')
   OR jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Invalid posted action' USING ERRCODE='22023'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=p_tenant_id AND g.id=p_gift_id) THEN RAISE EXCEPTION 'Gift not found' USING ERRCODE='P0002'; END IF;
 IF p_action='refund' THEN PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.run_refunds'); END IF;
 caps:=authz.assignment_capabilities(ctx.assignment_id);
 digest:=sha256(convert_to(jsonb_build_array(p_gift_id,p_action,p_proposal,p_revision,reason)::text,'UTF8'));
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_tenant_id::text||p_command::text,26817));
 SELECT c.actor_id,c.assignment_id,c.digest,c.result INTO saved FROM private.posted_item_commands c WHERE c.tenant_id=p_tenant_id AND c.command_id=p_command;
 IF FOUND THEN
   IF saved.actor_id<>ctx.actor_id OR saved.assignment_id<>ctx.assignment_id OR saved.digest<>digest THEN
     RAISE EXCEPTION 'Item key belongs to another command' USING ERRCODE='23505'; END IF;
   IF saved.result->>'status'='pending' THEN PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.request_corrections');
   ELSIF p_action<>'refund' THEN PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.apply_corrections'); END IF;
   RETURN saved.result;
 END IF;
 required:=private.posted_action_needs_approval(p_tenant_id,p_action) OR (p_action<>'refund' AND NOT 'contributions.apply_corrections'=ANY(caps));
 IF required AND p_revision IS NOT NULL THEN
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::text,2681));
 END IF;
 IF p_revision IS NOT NULL AND p_revision IS DISTINCT FROM private.posted_action_revision(p_tenant_id,p_gift_id) THEN
   RAISE EXCEPTION 'Gift revision changed' USING ERRCODE='40001'; END IF;
 IF required THEN
   result:=tenant_guard.request_contribution_change(p_tenant_id,p_gift_id,p_action,p_proposal,reason,true,p_command,false);
 ELSIF p_action='refund' THEN
   IF p_proposal-ARRAY['amountCents','lines']<>'{}'::jsonb OR jsonb_typeof(p_proposal->'amountCents') IS DISTINCT FROM 'number'
     OR (p_proposal->>'amountCents') !~ '^[1-9][0-9]{0,14}$' THEN RAISE EXCEPTION 'Invalid refund amount' USING ERRCODE='22023'; END IF;
   result:=private.reserve_posted_refund(ctx,p_gift_id,(p_proposal->>'amountCents')::bigint,p_proposal->'lines',p_command,reason,p_revision);
 ELSE
   result:=tenant_guard.correct_posted_gift(p_tenant_id,p_gift_id,coalesce(p_revision,private.posted_action_revision(p_tenant_id,p_gift_id)),p_command,p_action,p_proposal,reason,true);
 END IF;
 INSERT INTO private.posted_item_commands(tenant_id,command_id,actor_id,assignment_id,posted_gift_id,digest,result)
 VALUES(p_tenant_id,p_command,ctx.actor_id,ctx.assignment_id,p_gift_id,digest,result);
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean),tenant_guard.decide_contribution_change_request(uuid,uuid,text,text,boolean) TO authenticated;
CREATE OR REPLACE FUNCTION tenant_guard.read_contribution_change_approvals(p_tenant_id uuid, p_gift_id uuid, p_by_donation boolean)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_caps text[];
  v_gift record;
  v_requests jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'admin.gifts.manage');
  v_caps := authz.assignment_capabilities(v_ctx.assignment_id);
  IF NOT (v_caps && ARRAY['contributions.request_corrections','contributions.approve_corrections','contributions.apply_corrections','contributions.run_refunds']) THEN
    RAISE EXCEPTION 'Contribution request access required.' USING ERRCODE='42501';
  END IF;
  SELECT g.id,g.posting_kind,g.currency,g.legal_entity_id INTO v_gift FROM public.posted_gifts g WHERE g.tenant_id=v_ctx.tenant_id AND
    ((p_by_donation AND g.donation_id=p_gift_id) OR (NOT p_by_donation AND g.id=p_gift_id));
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',r.id,'action',r.action_type,'proposal',r.payload,
    'reason',r.reason,'status',pg_catalog.substr(r.status,10),'decisionReason',r.decision_reason,
    'canDecide',r.status='decision_pending' AND r.requested_by_profile_id IS DISTINCT FROM v_ctx.actor_id AND 'contributions.approve_corrections'=ANY(v_caps))
    ORDER BY r.created_at DESC,r.id DESC),'[]'::jsonb) INTO v_requests
    FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id AND r.posted_gift_id=v_gift.id
      AND (r.requested_by_profile_id=v_ctx.actor_id OR 'contributions.approve_corrections'=ANY(v_caps));
  RETURN pg_catalog.jsonb_build_object('giftId',v_gift.id,'currency',v_gift.currency,'imported',v_gift.posting_kind='import',
    'revision', private.posted_action_revision(v_ctx.tenant_id,v_gift.id),
    'lines', (SELECT coalesce(jsonb_agg(jsonb_build_object('id',l.id,'number',l.line_number) ORDER BY l.line_number),'[]'::jsonb)
      FROM public.posted_gift_lines l WHERE l.tenant_id=v_ctx.tenant_id AND l.posted_gift_id=v_gift.id AND NOT l.is_fee_cover),
    'directActions',(SELECT coalesce(jsonb_agg(a.action),'[]'::jsonb) FROM pg_catalog.unnest(ARRAY['amount_correction','designation_correction','fund_correction','anonymity_correction','imported_void','refund']) a(action)
      WHERE NOT private.posted_action_needs_approval(v_ctx.tenant_id,a.action)
        AND (a.action<>'imported_void' OR v_gift.posting_kind='import')
        AND CASE WHEN a.action='refund' THEN 'contributions.run_refunds'=ANY(v_caps) AND v_gift.posting_kind='online_intake'
          AND EXISTS(SELECT 1 FROM private.staff_refund_activation f WHERE f.tenant_id=v_ctx.tenant_id)
          ELSE 'contributions.apply_corrections'=ANY(v_caps) END),
    'funds', CASE WHEN v_caps && ARRAY['contributions.request_corrections','contributions.apply_corrections'] THEN (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',f.id,'name',f.name) ORDER BY f.name,f.id),'[]'::jsonb) FROM public.funds f WHERE f.tenant_id=v_ctx.tenant_id AND f.legal_entity_id=v_gift.legal_entity_id AND f.currency=v_gift.currency AND f.is_active AND f.public_visibility<>'hidden' AND NOT f.is_reserved_fee_cover) ELSE '[]'::jsonb END,
    'canRequest','contributions.request_corrections'=ANY(v_caps),
    'canRefund','contributions.run_refunds'=ANY(v_caps) AND v_gift.posting_kind='online_intake','requests',v_requests);
END $function$;
CREATE OR REPLACE FUNCTION tenant_guard.resolve_parked_provider_work(p_tenant_id uuid, p_kind text, p_id uuid, p_generation integer, p_action text, p_reason text, p_confirmed boolean, p_event uuid, p_lines jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
 ctx tenant_guard.command_context; op record; ec record; inbound record; intake record; prior record; obj jsonb; applied jsonb;
 v_account text; v_mode boolean; v_source uuid; v_target uuid; v_binding uuid; v_proof uuid; pi text; v_decision text;
 reason text; stage uuid; v_unchanged boolean; v_cancel boolean; v_dead_letter boolean; v_prior_case uuid; v_live_binding text; v_entity uuid;
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant_id,'contributions.use_provider_actions');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.use_provider_actions');
 reason:=private.confirm_contribution_change(p_reason,p_confirmed);
 IF p_generation IS NULL OR p_generation<0 OR p_id IS NULL OR p_action IS NULL OR p_action NOT IN ('adopt','abandon','retry')
  OR p_kind IS NULL OR p_kind NOT IN ('operation','event_case','event') THEN RAISE EXCEPTION 'Invalid decision' USING ERRCODE='22023'; END IF;
 v_decision:=CASE p_action WHEN 'adopt' THEN 'adopted' WHEN 'abandon' THEN 'abandoned' ELSE 'retried' END;
 IF p_kind='event' THEN
   SELECT e.id,e.provider_account_id,e.livemode,e.processing_status,e.process_attempts,e.processing_outcome INTO inbound
   FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=p_id AND (e.event_type LIKE 'payment_intent.%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%') FOR NO KEY UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Event unavailable' USING ERRCODE='P0002'; END IF;
   IF p_action<>'retry' OR p_event IS NOT NULL OR p_lines IS NOT NULL THEN RAISE EXCEPTION 'Only a retry is available' USING ERRCODE='22023'; END IF;
   IF EXISTS(SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant_id AND r.item_kind='event'
      AND r.item_id=p_id AND r.attempt_generation=p_generation AND r.outcome='retried') THEN
     RETURN jsonb_build_object('outcome','retried','replayed',true);
   END IF;
   IF inbound.processing_status<>'dead_letter' OR inbound.process_attempts<>p_generation OR inbound.processing_outcome->>'outcome'='operation_contradiction' THEN
     RAISE EXCEPTION 'Event is unavailable for retry' USING ERRCODE='55000';
   END IF;
   UPDATE public.stripe_connect_events e SET processing_status='failed',dead_letter_at=NULL,
      max_attempts=greatest(e.max_attempts,e.process_attempts+1),next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE e.id=p_id AND e.tenant_id=p_tenant_id;
   INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
     evidence_event_id,provider_account_ref,livemode)
   VALUES(p_tenant_id,p_kind,p_id,p_generation,'retried',reason,ctx.actor_id,ctx.assignment_id,p_id,inbound.provider_account_id,inbound.livemode);
   INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
   VALUES(p_tenant_id,ctx.actor_id,'parked_provider_work_resolved',p_kind,p_id::text,jsonb_build_object('outcome','retried','generation',p_generation,'assignment_id',ctx.assignment_id));
   RETURN jsonb_build_object('outcome','retried','replayed',false);
 END IF;
 IF p_kind='operation' THEN
   SELECT o.provider_account_ref,o.livemode INTO v_account,v_mode FROM public.donation_saga_outbox o
    WHERE o.tenant_id=p_tenant_id AND o.id=p_id AND o.kind='provider_request';
   IF NOT FOUND THEN RAISE EXCEPTION 'Item unavailable' USING ERRCODE='P0002'; END IF;
   v_proof:=p_event;
 ELSE
   SELECT c.kind,c.event_id,c.provenance,c.payment_object_id,c.donation_id,coalesce(c.provider_account_ref,e.provider_account_id) acc,
     coalesce(c.livemode,e.livemode) live INTO ec FROM public.payment_event_cases c
     LEFT JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.id=c.event_id
    WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','amount_mismatch','operation_contradiction');
   IF NOT FOUND THEN RAISE EXCEPTION 'Item unavailable' USING ERRCODE='P0002'; END IF;
   IF p_event IS NOT NULL AND ec.event_id IS NOT NULL AND p_event<>ec.event_id THEN RAISE EXCEPTION 'Evidence unavailable' USING ERRCODE='P0002'; END IF;
   v_account:=ec.acc;v_mode:=ec.live;v_proof:=coalesce(ec.event_id,p_event);v_source:=ec.donation_id;
 END IF;
 IF v_proof IS NOT NULL THEN
   PERFORM e.id FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=v_proof
    AND e.provider_account_id=v_account AND e.livemode=v_mode FOR NO KEY UPDATE;
   IF NOT FOUND THEN RAISE EXCEPTION 'Evidence unavailable' USING ERRCODE='P0002'; END IF;
 END IF;
 SELECT a.legal_entity_id INTO v_entity FROM public.payment_provider_accounts a WHERE a.tenant_id=p_tenant_id AND a.provider_account_id=v_account AND a.livemode=v_mode FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Account unavailable' USING ERRCODE='P0002'; END IF;
 IF p_kind='operation' THEN
   -- Refund commands take binding and intake before the operation, as the worker and reducer do.
   PERFORM b.id FROM public.donation_saga_outbox o JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
    WHERE o.tenant_id=p_tenant_id AND o.id=p_id AND o.request_kind='refund' FOR SHARE OF b;
   PERFORM d.id FROM public.donation_saga_outbox o JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    WHERE o.tenant_id=p_tenant_id AND o.id=p_id AND o.request_kind='refund' FOR NO KEY UPDATE OF d;
   SELECT o.id,o.status,o.request_kind,o.donation_id,o.attempt_count,o.max_attempts,o.outcome_unknown,o.park_reason,o.request_params,o.first_sent_at,o.send_deadline
    INTO STRICT op FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id AND o.id=p_id AND o.kind='provider_request' FOR NO KEY UPDATE;
   v_source:=op.donation_id; v_cancel:=op.request_kind='cancel_payment'; v_dead_letter:=op.status='dead_letter';
 ELSE
   PERFORM c.id FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id FOR NO KEY UPDATE;
 END IF;
 SELECT r.outcome,r.donation_id,r.evidence_event_id INTO prior FROM public.parked_provider_resolutions r
  WHERE r.tenant_id=p_tenant_id AND r.item_kind=p_kind AND r.item_id=p_id AND r.attempt_generation=p_generation;
 IF FOUND THEN
   -- Compare the UUID values that the original decision wrote, preserving allocation order.
   IF p_action='adopt' AND jsonb_typeof(p_lines)='array' THEN
     BEGIN
       SELECT coalesce(jsonb_agg((j.line-ARRAY['fund_id','missionary_id']) ||
         jsonb_strip_nulls(jsonb_build_object('fund_id',(j.line->>'fund_id')::uuid,
           'missionary_id',(j.line->>'missionary_id')::uuid)) ORDER BY j.pos),'[]'::jsonb)
       INTO p_lines FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY j(line,pos);
     EXCEPTION WHEN data_exception THEN RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000';
     END;
   END IF;
   IF prior.outcome<>v_decision OR prior.evidence_event_id IS DISTINCT FROM v_proof
     OR (p_action='adopt' AND p_lines IS DISTINCT FROM (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
       'fund_id',l.fund_id,'missionary_id',l.missionary_id,'amount',l.amount)) ORDER BY l.line_number)
       FROM public.donation_intake_lines l WHERE l.tenant_id=p_tenant_id AND l.donation_id=prior.donation_id
       AND prior.donation_id IS DISTINCT FROM v_source)) THEN RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000'; END IF;
   RETURN jsonb_build_object('outcome',prior.outcome,'donationId',prior.donation_id,'replayed',true);
 END IF;
 IF p_kind='operation' THEN
   IF op.status NOT IN ('parked','dead_letter') OR private.parked_operation_generation(p_tenant_id,p_id,op.attempt_count)<>p_generation THEN RAISE EXCEPTION 'Item changed' USING ERRCODE='55000'; END IF;
   SELECT c.id INTO v_prior_case FROM public.payment_repair_cases c WHERE c.tenant_id=p_tenant_id AND c.operation_id=op.id AND c.resolved_at IS NULL FOR NO KEY UPDATE;
 ELSIF p_generation<>0 OR p_action<>'adopt' OR EXISTS(SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Case is unavailable for this decision' USING ERRCODE='55000';
 END IF;
 SELECT d.id,d.status,d.amount,d.currency,d.stripe_payment_intent_id,d.payment_account_binding_id,d.legal_entity_id,d.abandoned_by
 INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant_id AND d.id=v_source AND d.provider_account_ref=v_account AND d.livemode=v_mode FOR NO KEY UPDATE;
 IF v_source IS NOT NULL AND NOT FOUND THEN RAISE EXCEPTION 'Intake unavailable' USING ERRCODE='P0002'; END IF;
 IF v_source IS NULL THEN
   SELECT b.id INTO v_binding FROM public.payment_account_bindings b WHERE b.tenant_id=p_tenant_id AND b.provider_account_ref=v_account AND b.livemode=v_mode AND b.legal_entity_id=v_entity ORDER BY b.version DESC,b.id LIMIT 1;
 ELSE v_binding:=intake.payment_account_binding_id; END IF;
 SELECT b.status INTO v_live_binding FROM public.payment_account_bindings b WHERE b.id=v_binding AND b.tenant_id=p_tenant_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'Binding unavailable' USING ERRCODE='P0002'; END IF;
 IF v_proof IS NOT NULL THEN
   obj:=private.parked_payment_proof(p_tenant_id,v_proof,v_account,v_mode);pi:=obj->>'id';
   IF obj IS NULL THEN RAISE EXCEPTION 'Verified payment evidence required' USING ERRCODE='55000'; END IF;
   IF p_kind='operation' THEN
     IF op.request_kind='cancel_payment' THEN
       IF op.request_params->>'payment_intent' IS DISTINCT FROM pi OR
         (obj#>>'{metadata,asym_intake}' IS NOT NULL AND obj#>>'{metadata,asym_intake}'<>v_source::text) THEN
         RAISE EXCEPTION 'Evidence does not identify this cancellation' USING ERRCODE='55000';
       END IF;
     ELSIF (intake.stripe_payment_intent_id IS NOT NULL AND intake.stripe_payment_intent_id<>pi)
       OR ((obj#>>'{metadata,asym_operation}'=p_id::text AND obj#>>'{metadata,asym_intake}'=v_source::text)
       OR (intake.stripe_payment_intent_id=pi AND (obj#>>'{metadata,asym_operation}' IS NULL OR obj#>>'{metadata,asym_operation}'=p_id::text)
         AND (obj#>>'{metadata,asym_intake}' IS NULL OR obj#>>'{metadata,asym_intake}'=v_source::text))) IS NOT TRUE THEN
       RAISE EXCEPTION 'Evidence does not identify this operation' USING ERRCODE='55000';
     END IF;
   ELSIF ec.payment_object_id IS DISTINCT FROM pi OR (intake.stripe_payment_intent_id IS NOT NULL AND intake.stripe_payment_intent_id<>pi) THEN RAISE EXCEPTION 'Evidence does not identify this case' USING ERRCODE='55000'; END IF;
 END IF;
 v_target:=v_source;
 IF p_action IN ('retry','abandon') THEN
   IF EXISTS (SELECT 1 FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.provider_account_id=v_account
     AND e.livemode=v_mode AND e.event_type='payment_intent.succeeded'
     AND ((e.raw_payload#>>'{data,object,metadata,asym_operation}'=p_id::text AND e.raw_payload#>>'{data,object,metadata,asym_intake}'=v_source::text)
      OR e.raw_payload#>>'{data,object,id}'=intake.stripe_payment_intent_id)
     AND private.parked_payment_proof(p_tenant_id,e.id,v_account,v_mode) IS NOT NULL) AND op.request_kind='create_payment' THEN
      RAISE EXCEPTION 'Collection already reported' USING ERRCODE='55000';
   END IF;
 END IF;
 IF p_action='retry' THEN
   IF v_live_binding='disconnected' OR (op.first_sent_at IS NOT NULL AND clock_timestamp()+interval '900 seconds'>op.send_deadline) THEN
     RAISE EXCEPTION 'A full lease must fit on the original binding' USING ERRCODE='55000'; END IF;
   UPDATE public.donation_saga_outbox o SET status=CASE WHEN op.first_sent_at IS NULL THEN 'queued' ELSE 'retry_wait' END,
    max_attempts=greatest(o.max_attempts,o.attempt_count+1),next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
    WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
 ELSIF p_action='abandon' THEN
   IF NOT ((op.status='dead_letter' AND NOT op.outcome_unknown) OR (op.first_sent_at IS NULL AND NOT op.outcome_unknown)
     OR (op.request_kind='cancel_payment' AND obj->>'status'='succeeded' AND (obj->>'amount_received')::bigint>0)
     OR (op.request_kind='create_payment' AND obj->>'status'='canceled' AND (obj->>'amount_received')::bigint=0)) IS TRUE THEN
      RAISE EXCEPTION 'Nonperformance proof required' USING ERRCODE='55000'; END IF;
   UPDATE public.donation_saga_outbox o SET status='abandoned',outcome_unknown=false,updated_at=clock_timestamp() WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
   IF op.request_kind='create_payment' THEN
     IF (intake.status NOT IN ('pending','failed','processing') AND (intake.status='abandoned' AND intake.abandoned_by='sweep') IS NOT TRUE) OR EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=v_source) THEN
       RAISE EXCEPTION 'Only an unpaid intake can be closed' USING ERRCODE='55000'; END IF;
     IF intake.status='processing' THEN UPDATE public.donations d SET status='failed' WHERE d.tenant_id=p_tenant_id AND d.id=v_source; END IF;
     UPDATE public.donations d SET status='abandoned',abandoned_by='staff',updated_at=clock_timestamp() WHERE d.tenant_id=p_tenant_id AND d.id=v_source AND d.status<>'abandoned';
   END IF;
 ELSIF v_cancel THEN
   IF (obj->>'status'='canceled' AND (obj->>'amount_received')::bigint=0 AND p_lines IS NULL) IS NOT TRUE THEN
     RAISE EXCEPTION 'Signed cancellation required' USING ERRCODE='55000';
   END IF;
   UPDATE public.donation_saga_outbox o SET status='adopted',provider_object_id=pi,outcome_unknown=false,updated_at=clock_timestamp()
   WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
 ELSE
   IF EXISTS(SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=p_tenant_id AND l.record_type='stripe_connect_event'
       AND l.record_id=v_proof::text AND l.relationship='payment_contradiction' AND (l.metadata->>'reason' IS DISTINCT FROM 'amount_mismatch'
         AND (v_dead_letter AND l.metadata->>'reason'='request_dead_letter') IS NOT TRUE)) THEN
     RAISE EXCEPTION 'Resolve the conflicting payment evidence first' USING ERRCODE='55000';
   END IF;
   IF (obj->>'status'='succeeded' AND (obj->>'amount_received')::bigint>0) IS NOT TRUE THEN RAISE EXCEPTION 'Collection proof required' USING ERRCODE='55000'; END IF;
   IF p_kind='operation' THEN
     IF op.request_kind<>'create_payment' THEN RAISE EXCEPTION 'Evidence must prove a collection' USING ERRCODE='55000'; END IF;
   END IF;
   IF EXISTS(SELECT 1 FROM public.parked_provider_resolutions r WHERE r.tenant_id=p_tenant_id AND r.outcome='adopted'
    AND r.provider_account_ref=v_account AND r.livemode=v_mode AND r.payment_object_id=pi) THEN RAISE EXCEPTION 'Collection already adopted' USING ERRCODE='55000'; END IF;
   IF p_kind='event_case' AND EXISTS(SELECT 1 FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id
    AND o.provider_account_ref=v_account AND o.livemode=v_mode AND o.request_kind='create_payment'
    AND (o.id::text=obj#>>'{metadata,asym_operation}' OR o.donation_id=v_source) AND o.status IN ('parked','dead_letter')) THEN RAISE EXCEPTION 'Resolve the linked operation' USING ERRCODE='55000'; END IF;
   v_unchanged:=p_kind='operation' AND private.parked_checkout_matches(p_tenant_id,v_source,v_proof,obj);
   IF p_kind='operation' THEN
     UPDATE public.donation_saga_outbox o SET status='adopted',provider_object_id=pi,outcome_unknown=false,updated_at=clock_timestamp()
      WHERE o.tenant_id=p_tenant_id AND o.id=p_id;
   END IF;
   IF v_unchanged THEN
     IF p_lines IS NOT NULL THEN RAISE EXCEPTION 'Use the sealed checkout allocations' USING ERRCODE='22023'; END IF;
     UPDATE public.donations d SET stripe_payment_intent_id=pi WHERE d.tenant_id=p_tenant_id AND d.id=v_source;
     applied:=tenant_guard.money_apply_payment_event(v_proof);
     IF applied->>'outcome' IS DISTINCT FROM 'applied' OR NOT EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=v_source) THEN
       RAISE EXCEPTION 'Collection could not be applied' USING ERRCODE='55000'; END IF;
   ELSE
     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);
     IF v_source IS NOT NULL AND intake.status IN ('pending','processing','failed') THEN
       IF intake.status='processing' THEN UPDATE public.donations d SET status='failed' WHERE d.tenant_id=p_tenant_id AND d.id=v_source; END IF;
       UPDATE public.donations d SET status='abandoned',abandoned_by='staff',updated_at=clock_timestamp() WHERE d.tenant_id=p_tenant_id AND d.id=v_source;
     END IF;
   END IF;
 END IF;
 INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
  source_donation_id,donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
 VALUES(p_tenant_id,p_kind,p_id,p_generation,v_decision,reason,ctx.actor_id,ctx.assignment_id,v_source,v_target,v_proof,v_account,v_mode,coalesce(pi,intake.stripe_payment_intent_id));
 IF p_action='adopt' AND v_target IS DISTINCT FROM v_source THEN
   -- Financial decisions already attached to the original intake need individual review.
   IF EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id AND f.donation_id=v_source)
      OR EXISTS (SELECT 1 FROM public.contribution_refund_attempts a WHERE a.tenant_id=p_tenant_id AND a.donation_id=v_source) THEN
     RAISE EXCEPTION 'Review existing refund or dispute before transfer' USING ERRCODE='55000';
   END IF;
   IF intake.stripe_payment_intent_id IS NULL THEN
     UPDATE public.donations d SET status='completed',stripe_payment_intent_id=pi WHERE d.tenant_id=p_tenant_id AND d.id=v_target;
   ELSE
     PERFORM private.transfer_parked_payment_reference(p_tenant_id,v_source,v_target,pi);
   END IF;
   INSERT INTO public.payment_observations(tenant_id,donation_id,event_id,provider_account_ref,livemode,payment_object_id,effect_kind,provider_created_at,amount,currency)
   SELECT p_tenant_id,v_target,e.id,v_account,v_mode,pi,'succeeded',e.event_created_at,(obj->>'amount_received')::bigint,obj->>'currency'
     FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=v_proof;
 END IF;
 IF v_prior_case IS NOT NULL THEN
   UPDATE public.payment_repair_cases c SET resolution=v_decision,resolution_reason=reason,resolved_by=ctx.actor_id,resolved_assignment_id=ctx.assignment_id,
    resolved_at=clock_timestamp(),resolution_details=jsonb_build_object('evidence_event_id',v_proof,'donation_id',v_target)
    WHERE c.id=v_prior_case AND c.tenant_id=p_tenant_id AND c.resolved_at IS NULL;
 END IF;
 IF p_action='adopt' AND obj->>'status'='succeeded' THEN
   UPDATE public.payment_event_cases c SET resolution='adopted',resolution_reason=reason,resolved_by=ctx.actor_id,resolved_assignment_id=ctx.assignment_id,
    resolved_at=clock_timestamp(),resolution_details=jsonb_build_object('evidence_event_id',v_proof,'donation_id',v_target)
    WHERE c.tenant_id=p_tenant_id AND c.resolved_at IS NULL AND
     ((p_kind='event_case' AND c.id=p_id) OR (c.payment_object_id=pi AND (
       (c.event_id=v_proof AND c.donation_id IS NOT DISTINCT FROM v_source)
       OR (c.event_id IS NULL AND c.provenance='reconciliation' AND c.provider_account_ref=v_account AND c.livemode=v_mode
         AND (c.donation_id=v_source OR c.donation_id IS NULL) AND c.kind IN ('amount_mismatch','unmatched_payment','effect_missing_in_core')
         AND c.provider_object @> jsonb_build_object('id',pi,'status','succeeded','amount_received',obj->'amount_received','currency',obj->>'currency')))));
 END IF;
 INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
 VALUES(p_tenant_id,ctx.actor_id,'parked_provider_work_resolved',p_kind,p_id::text,jsonb_build_object('outcome',v_decision,'generation',p_generation,'assignment_id',ctx.assignment_id));
 RETURN jsonb_build_object('outcome',v_decision,'donationId',v_target,'replayed',false);
END $function$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
CREATE OR REPLACE FUNCTION public.apply_posted_gift_item(p_gift_id uuid,p_command uuid,p_action text,p_proposal jsonb,p_revision integer,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT tenant_guard.apply_posted_gift_item(authz.request_tenant_id(),p_gift_id,p_command,p_action,p_proposal,p_revision,p_reason,p_confirmed)
$$;
REVOKE ALL ON FUNCTION public.apply_posted_gift_item(uuid,uuid,text,jsonb,integer,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.apply_posted_gift_item(uuid,uuid,text,jsonb,integer,text,boolean),public.decide_contribution_change_request(uuid,text,text,boolean) TO authenticated;

CREATE OR REPLACE FUNCTION private.parked_work_page(p_tenant uuid, p_before timestamp with time zone, p_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
 WITH candidates AS MATERIALIZED (
  (SELECT 'operation' AS kind,o.id,o.created_at FROM public.donation_saga_outbox o
   WHERE o.tenant_id=p_tenant AND o.kind='provider_request' AND o.status IN ('parked','dead_letter')
    AND (o.created_at,o.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY o.created_at DESC,o.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event_case',c.id,c.created_at FROM public.payment_event_cases c
   WHERE c.tenant_id=p_tenant AND c.resolved_at IS NULL
    AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','operation_contradiction','amount_mismatch')
    AND (c.created_at,c.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY c.created_at DESC,c.id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event',e.id,e.received_at FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant AND e.processing_status='dead_letter' AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'operation_contradiction' AND (e.event_type LIKE 'payment_intent.%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%')
    AND (e.received_at,e.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit+1)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED (SELECT * FROM candidates ORDER BY created_at DESC,id DESC LIMIT p_limit),
 visible AS MATERIALIZED (SELECT private.parked_visible_fields() AS fields),
 items AS (
  SELECT p.created_at,p.id,jsonb_strip_nulls(jsonb_build_object('id',p.id,'kind',p.kind,'createdAt',p.created_at,
   'generation',coalesce(private.parked_operation_generation(p_tenant,o.id,o.attempt_count),CASE WHEN p.kind='event' THEN e.process_attempts END,0),'attempt',o.attempt_count,'state',coalesce(o.status,c.kind,e.processing_status),'requestKind',o.request_kind,
   'refundCanRetry',CASE WHEN o.request_kind='refund' THEN binding.status IN ('active','restricted') AND
       (o.send_deadline IS NULL OR statement_timestamp()+interval '900 seconds'<=o.send_deadline) AND reservation.state='held' AND reservation.refund_id IS NULL END,
   'refundCanAbandon',CASE WHEN o.request_kind='refund' THEN NOT o.outcome_unknown AND (o.status='dead_letter' OR o.first_sent_at IS NULL) END,
   'donationId',coalesce(o.donation_id,c.donation_id),'evidenceEventId',CASE WHEN verified.obj IS NOT NULL THEN coalesce(c.event_id,proof.id) END,
   'evidenceStatus',verified.obj->>'status',
   'collectedAmount',CASE WHEN 'amount'=ANY(v.fields) AND verified.obj->>'status'='succeeded' THEN (verified.obj->>'amount_received')::bigint END,
   'collectedCurrency',CASE WHEN 'currency'=ANY(v.fields) AND verified.obj->>'status'='succeeded' THEN verified.obj->>'currency' END,
   'requiresLines',CASE WHEN o.request_kind IS DISTINCT FROM 'cancel_payment' AND verified.obj->>'status'='succeeded' THEN NOT private.parked_checkout_matches(p_tenant,o.donation_id,coalesce(c.event_id,proof.id),verified.obj) END,
   'amount',CASE WHEN 'amount'=ANY(v.fields) THEN coalesce(o.amount,CASE WHEN e.raw_payload#>>'{data,object,amount_received}' ~ '^[0-9]{1,15}$' THEN (e.raw_payload#>>'{data,object,amount_received}')::bigint END) END,
   'currency',CASE WHEN 'currency'=ANY(v.fields) THEN coalesce(o.currency,e.raw_payload#>>'{data,object,currency}') END,
   'account',CASE WHEN 'provider_account_ref'=ANY(v.fields) THEN coalesce(o.provider_account_ref,c.provider_account_ref,e.provider_account_id) END,
   'paymentObject',CASE WHEN 'stripe_payment_intent_id'=ANY(v.fields) THEN coalesce(d.stripe_payment_intent_id,c.payment_object_id,proof.pi) END)) AS item
  FROM page p CROSS JOIN visible v
  LEFT JOIN public.donation_saga_outbox o ON p.kind='operation' AND o.tenant_id=p_tenant AND o.id=p.id
  LEFT JOIN public.donations d ON d.tenant_id=p_tenant AND d.id=o.donation_id
  LEFT JOIN private.posted_refund_reservations reservation ON o.request_kind='refund' AND reservation.tenant_id=p_tenant AND reservation.operation_id=o.id
  LEFT JOIN public.payment_account_bindings binding ON o.request_kind='refund' AND binding.tenant_id=p_tenant AND binding.id=d.payment_account_binding_id
  LEFT JOIN public.payment_event_cases c ON p.kind='event_case' AND c.tenant_id=p_tenant AND c.id=p.id
  LEFT JOIN public.stripe_connect_events e ON e.tenant_id=p_tenant AND e.id=CASE WHEN p.kind='event' THEN p.id ELSE c.event_id END
  LEFT JOIN LATERAL (
   SELECT s.id,s.raw_payload#>>'{data,object,id}' AS pi FROM public.stripe_connect_events s WHERE s.tenant_id=p_tenant
    AND s.provider_account_id=coalesce(o.provider_account_ref,c.provider_account_ref)
    AND s.livemode=coalesce(o.livemode,c.livemode) AND s.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
    AND ((s.raw_payload#>>'{data,object,metadata,asym_operation}'=o.id::text AND s.raw_payload#>>'{data,object,metadata,asym_intake}'=o.donation_id::text)
     OR s.raw_payload#>>'{data,object,id}'=coalesce(d.stripe_payment_intent_id,c.payment_object_id))
   ORDER BY s.event_created_at DESC,s.id DESC LIMIT 1
  ) proof ON o.request_kind IS DISTINCT FROM 'refund'
  CROSS JOIN LATERAL (SELECT private.parked_payment_proof(p_tenant,coalesce(c.event_id,proof.id),
    coalesce(o.provider_account_ref,c.provider_account_ref,e.provider_account_id),coalesce(o.livemode,c.livemode,e.livemode)) AS obj) verified
 )
 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(item ORDER BY created_at DESC,id DESC) FROM items),'[]'::jsonb),
   'next',CASE WHEN (SELECT count(*) FROM candidates)>p_limit THEN
   (SELECT jsonb_build_object('createdAt',created_at,'id',id) FROM page ORDER BY created_at,id LIMIT 1) END)
$function$;
NOTIFY pgrst,'reload schema';
COMMIT;
