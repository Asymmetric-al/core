-- EXPAND-EXCEPTION: Replaces tenant_guard.request_contribution_change and tenant_guard.read_contribution_change_approvals in place, keeping their signatures, return shape, marks, owner and grants. The final REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3339
-- AL-3339 / ISM-39: a staff refund request is offered and accepted only where
-- the organization's staff refunds are activated.
--
-- private.staff_refund_activation is the launch gate for staff refunds. No
-- product command writes it: an organization's row is added outside the
-- product when its refunds go live. private.reserve_posted_refund refuses a
-- refund without that row ('Refund unavailable', 55000), and the posted
-- changes read already left refund out of directActions without it. Two
-- paths ignored the gate:
--
-- 1. tenant_guard.read_contribution_change_approvals answered canRefund from
--    the refund capability and an online gift alone, so the posted gift
--    panel offered Request refund to an organization whose refunds are off.
--    canRefund now also requires the organization's activation row, the
--    predicate directActions already uses.
-- 2. tenant_guard.request_contribution_change stored a refund request as
--    decision_pending without the row. Its approval then always failed in
--    private.reserve_posted_refund, and the open request held tenant close
--    until someone rejected it. A new refund request (direct or through
--    tenant_guard.apply_posted_gift_item) is now refused with the same
--    'Refund unavailable' (55000) before anything is written. A replay of an
--    existing request key still answers that request, the direct-mode
--    approval probe is unchanged, and the approval guard stays.
--
-- Nothing is activated: no row is written to private.staff_refund_activation.
-- Existing requests are not changed; an approver can still reject one.
--
-- Locks: metadata only, on the two replaced functions. No row is read or
-- written. lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Recovery probe:
--   SELECT position('staff_refund_activation' in pg_catalog.pg_get_functiondef(
--            'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure)) > 0
--      AND position('staff_refund_activation' in pg_catalog.pg_get_functiondef(
--            'tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure)) > 0
--      AS committed;
--
-- Down: rollback_20270254010000_al3339_ism39_refund_activation_request_guard.sql
-- restores both definitions as 20270120010000 wrote and 20270126010000
-- amended them.

BEGIN;
SET LOCAL lock_timeout = '5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.request_contribution_change(p_tenant_id uuid, p_gift_id uuid, p_action text, p_proposal jsonb, p_reason text, p_confirmed boolean, p_key uuid, p_direct boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_gift record;
  v_required boolean;
  reviewed integer;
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
  IF p_proposal ? 'reviewedRevision' THEN
    IF jsonb_typeof(p_proposal->'reviewedRevision') <> 'number'
       OR (p_proposal->>'reviewedRevision') !~ '^[0-9]{1,10}$'
       OR (p_proposal->>'reviewedRevision')::numeric > 2147483647 THEN
      RAISE EXCEPTION 'Invalid reviewed gift revision.' USING ERRCODE='22023';
    END IF;
    reviewed := (p_proposal->>'reviewedRevision')::integer;
    p_proposal := p_proposal - 'reviewedRevision';
  END IF;
  IF NOT p_direct THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_ctx.tenant_id::text||p_key::text,26817));
  END IF;
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN
    p_proposal := pg_catalog.jsonb_set(p_proposal,'{designation}',
      pg_catalog.to_jsonb(pg_catalog.btrim(p_proposal->>'designation',E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF')));
  END IF;
  IF NOT p_direct THEN
    SELECT r.id,r.status,r.posted_gift_id,r.action_type,r.payload,r.reason,r.expected_revision INTO v_req
      FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id
        AND r.requester_assignment_id=v_ctx.assignment_id AND r.request_command_id=p_key;
    IF FOUND THEN
      IF p_action IN ('fund_correction','designation_correction') AND NOT p_proposal?'lineId' AND v_req.payload?'lineId' THEN
        p_proposal:=pg_catalog.jsonb_set(p_proposal,'{lineId}',v_req.payload->'lineId');
      END IF;
      IF (reviewed IS NOT NULL AND reviewed::text IS DISTINCT FROM v_req.expected_revision) OR (v_req.posted_gift_id,v_req.action_type,v_req.payload,v_req.reason) IS DISTINCT FROM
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

  IF reviewed IS NULL THEN
    RAISE EXCEPTION 'Review the gift revision.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::text,2681));
  IF reviewed IS DISTINCT FROM private.posted_action_revision(v_ctx.tenant_id,p_gift_id) THEN
    RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001';
  END IF;
  IF p_action='refund' AND NOT EXISTS(SELECT 1 FROM private.staff_refund_activation a WHERE a.tenant_id=v_ctx.tenant_id) THEN
    RAISE EXCEPTION 'Refund unavailable' USING ERRCODE='55000';
  END IF;
  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,requester_assignment_id,
    request_command_id,requested_by_profile_id,action_type,payload,reason,status,source_surface,expected_revision)
  VALUES (v_ctx.tenant_id,v_gift.id,v_ctx.assignment_id,p_key,v_ctx.actor_id,p_action,p_proposal,v_reason,'decision_pending','api',reviewed::text)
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

CREATE OR REPLACE FUNCTION tenant_guard.read_contribution_change_approvals(p_tenant_id uuid, p_gift_id uuid, p_by_donation boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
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
    'canRefund','contributions.run_refunds'=ANY(v_caps) AND v_gift.posting_kind='online_intake'
      AND EXISTS(SELECT 1 FROM private.staff_refund_activation f WHERE f.tenant_id=v_ctx.tenant_id),'requests',v_requests);
END $function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
