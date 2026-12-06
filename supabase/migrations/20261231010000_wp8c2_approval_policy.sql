-- Posted-gift approvals record a person's decision; no gift, receipt, mail or
-- provider operation is written. Old requests/batches keep their donation key
-- and statuses. Their pending scans and replay branches ignore decision_*.
-- Locks for this transaction: ACCESS EXCLUSIVE on contribution_correction_requests
-- for ALTER COLUMN, checks, FK, policy and index creation (VALIDATE otherwise
-- SHARE UPDATE EXCLUSIVE). The FK takes SHARE ROW EXCLUSIVE on posted_gifts.
-- GRANTs, routine creation and ownership take object/catalog locks. Field policy
-- classification writes take ROW EXCLUSIVE on field_policies. No data backfill.
-- Recovery probe: SELECT to_regprocedure('public.decide_contribution_change_request(uuid,text,text,boolean)') IS NOT NULL;
-- Down: roll back the app, then BEGIN as postgres. REVOKE EXECUTE from
-- authenticated on the four public wrappers below. SET LOCAL ROLE tenant_guard;
-- REVOKE EXECUTE from authenticated on all four matching tenant_guard functions
-- as their owner. RESET ROLE; COMMIT; reload the PostgREST schema. Retain the
-- columns, constraints, policies, indexes and all stored decisions.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.contribution_correction_requests
  ALTER COLUMN donation_id DROP NOT NULL,
  ADD COLUMN posted_gift_id uuid,
  ADD COLUMN requester_assignment_id uuid,
  ADD COLUMN request_command_id uuid,
  DROP CONSTRAINT contribution_correction_requests_status_check,
  ADD CONSTRAINT contribution_change_generation CHECK (
    (posted_gift_id IS NULL AND donation_id IS NOT NULL AND requester_assignment_id IS NULL
      AND request_command_id IS NULL AND status IN ('pending','approved','rejected','superseded'))
    OR (posted_gift_id IS NOT NULL AND donation_id IS NULL AND requester_assignment_id IS NOT NULL
      AND request_command_id IS NOT NULL AND status IN ('decision_pending','decision_approved','decision_refused')
      AND idempotency_key IS NULL AND applied_adjustment_id IS NULL)
  ) NOT VALID,
  ADD CONSTRAINT contribution_change_posted_gift_fk FOREIGN KEY (tenant_id,posted_gift_id)
    REFERENCES public.posted_gifts(tenant_id,id) ON DELETE RESTRICT NOT VALID;
ALTER TABLE public.contribution_correction_requests VALIDATE CONSTRAINT contribution_change_generation;
ALTER TABLE public.contribution_correction_requests VALIDATE CONSTRAINT contribution_change_posted_gift_fk;
CREATE UNIQUE INDEX contribution_change_request_command ON public.contribution_correction_requests
  (tenant_id, requester_assignment_id, request_command_id) WHERE posted_gift_id IS NOT NULL;
CREATE INDEX contribution_change_gift_history ON public.contribution_correction_requests
  (tenant_id, posted_gift_id, created_at DESC, id DESC) WHERE posted_gift_id IS NOT NULL;

ALTER POLICY "crm staff read" ON public.contribution_correction_requests USING (
  tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read()) AND posted_gift_id IS NULL);
CREATE POLICY tenant_guard_posted_changes ON public.contribution_correction_requests TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()) AND posted_gift_id IS NOT NULL)
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()) AND posted_gift_id IS NOT NULL);
GRANT SELECT (id,tenant_id,posted_gift_id,requester_assignment_id,request_command_id,requested_by_profile_id,
  action_type,payload,reason,status,created_at,decided_by_profile_id,decided_at,decision_reason)
  ON public.contribution_correction_requests TO tenant_guard;
GRANT INSERT (tenant_id,posted_gift_id,requester_assignment_id,request_command_id,requested_by_profile_id,
  action_type,payload,reason,status,source_surface) ON public.contribution_correction_requests TO tenant_guard;
GRANT UPDATE (status,decided_by_profile_id,decided_at,decision_reason,updated_at)
  ON public.contribution_correction_requests TO tenant_guard;
GRANT SELECT (ownership_mode,stronger_approval_categories,suppressed_gates),
      INSERT (ownership_mode,stronger_approval_categories,suppressed_gates),
      UPDATE (ownership_mode,stronger_approval_categories,suppressed_gates)
  ON public.contribution_approval_policies TO tenant_guard;

INSERT INTO public.field_policies (record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT 'contribution_correction_requests',field_key,surface,show AND surface='mission_control',false,false,
       category::public.field_sensitivity_category
FROM (VALUES
    ('id','internal',true),
    ('tenant_id','internal',true),
    ('donation_id','internal',true),
    ('action_type','financial',true),
    ('payload','financial',true),
    ('reason','care',true),
    ('requested_by_profile_id','internal',true),
    ('source_surface','internal',true),
    ('status','care',true),
    ('expected_revision','internal',true),
    ('idempotency_key','internal',false),
    ('receipt_delivery_proposal','financial',true),
    ('decided_by_profile_id','internal',true),
    ('decided_at','internal',true),
    ('decision_reason','financial',true),
    ('applied_adjustment_id','financial',true),
    ('approval_task_id','internal',true),
    ('follow_up_task_id','internal',true),
    ('created_at','internal',true),
    ('updated_at','internal',true),
    ('last_reminder_at','internal',true),
    ('escalated_at','internal',true),
    ('posted_gift_id','internal',true),
    ('requester_assignment_id','security',false),
    ('request_command_id','security',false)
) AS fields(field_key,category,show)
CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']::text[]) AS surface;

CREATE FUNCTION private.confirm_contribution_change(p_reason text,p_confirmed boolean)
RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_reason text;
BEGIN
  IF p_confirmed IS NOT TRUE THEN RAISE EXCEPTION 'Confirmation required.' USING ERRCODE='22023'; END IF;
  v_reason := pg_catalog.btrim(p_reason, E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'Enter a reason of 3 to 500 characters.' USING ERRCODE='22023';
  END IF;
  RETURN v_reason;
END $$;
REVOKE ALL ON FUNCTION private.confirm_contribution_change(text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.confirm_contribution_change(text,boolean) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_contribution_approval_policy(p_tenant_id uuid,p_mode text,p_stronger text[],p_suppressed text[],p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_actions text[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'contributions.manage_settings');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.manage_settings');
  v_reason := private.confirm_contribution_change(p_reason,p_confirmed);
  v_actions := ARRAY['amount_correction','fund_correction','designation_correction','anonymity_correction','imported_void','refund',
    'allocation_correction','receipt_correction','statement_correction','payment_state_correction','donor_relink','metadata_update',
    'resend_receipt','approve_staged_gift','retry_staged_gift','crm_repost','stripe_replay'];
  IF (p_mode IN ('separation_of_duties','one_approver','no_approval_required')
      AND p_stronger <@ v_actions AND p_suppressed <@ v_actions
      AND pg_catalog.cardinality(p_stronger)<=pg_catalog.cardinality(v_actions) AND pg_catalog.cardinality(p_suppressed)<=pg_catalog.cardinality(v_actions)
      AND COALESCE(pg_catalog.array_ndims(p_stronger),1)=1 AND COALESCE(pg_catalog.array_ndims(p_suppressed),1)=1) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid approval policy.' USING ERRCODE='22023';
  END IF;
  INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,stronger_approval_categories,suppressed_gates,updated_by)
  VALUES(v_ctx.tenant_id,p_mode,p_stronger,p_suppressed,v_ctx.actor_id)
  ON CONFLICT(tenant_id) DO UPDATE SET ownership_mode=EXCLUDED.ownership_mode,
    stronger_approval_categories=EXCLUDED.stronger_approval_categories,suppressed_gates=EXCLUDED.suppressed_gates,
    updated_by=EXCLUDED.updated_by,updated_at=pg_catalog.now();
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(v_ctx.tenant_id,v_ctx.actor_id,'contribution_approval_policy_set','contribution_approval_policy',v_ctx.tenant_id::text,
    pg_catalog.jsonb_build_object('mode',p_mode,'stronger',p_stronger,'suppressed',p_suppressed,
      'reason_sha256',pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_reason,'UTF8')),'hex')));
  RETURN pg_catalog.jsonb_build_object('ownershipMode',p_mode,'stronger',p_stronger,'suppressed',p_suppressed);
END $$;

CREATE FUNCTION tenant_guard.request_contribution_change(p_tenant_id uuid,p_gift_id uuid,p_action text,p_proposal jsonb,p_reason text,p_confirmed boolean,p_key uuid,p_direct boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_gift record;
  v_required boolean;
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
  IF (CASE
      WHEN p_action IN ('amount_correction','refund') THEN
        p_proposal - 'amountCents' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number'
        AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$'
        AND (p_action <> 'refund' OR v_gift.posting_kind='online_intake')
      WHEN p_action='fund_correction' THEN
        p_proposal - 'fundId' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'fundId')='string'
        AND EXISTS (SELECT 1 FROM public.funds f WHERE f.tenant_id=v_ctx.tenant_id
                    AND f.legal_entity_id=v_gift.legal_entity_id AND f.is_active AND NOT f.is_reserved_fee_cover AND f.currency=v_gift.currency AND f.id=(p_proposal->>'fundId')::uuid)
      WHEN p_action='designation_correction' THEN
        p_proposal - 'designation' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string'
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
      (p.ownership_mode<>'no_approval_required' AND NOT p_action=ANY(p.suppressed_gates))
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
END $$;

CREATE FUNCTION tenant_guard.decide_contribution_change_request(p_tenant_id uuid,p_request_id uuid,p_decision text,p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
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
END $$;

CREATE FUNCTION tenant_guard.read_contribution_change_approvals(p_tenant_id uuid,p_gift_id uuid,p_by_donation boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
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
  IF NOT (v_caps && ARRAY['contributions.request_corrections','contributions.approve_corrections']) THEN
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
    'funds', CASE WHEN 'contributions.request_corrections'=ANY(v_caps) THEN (SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id',f.id,'name',f.name) ORDER BY f.name,f.id),'[]'::jsonb) FROM public.funds f WHERE f.tenant_id=v_ctx.tenant_id AND f.legal_entity_id=v_gift.legal_entity_id AND f.currency=v_gift.currency AND f.is_active AND NOT f.is_reserved_fee_cover) ELSE '[]'::jsonb END,
    'canRequest','contributions.request_corrections'=ANY(v_caps),
    'canRefund','contributions.run_refunds'=ANY(v_caps) AND v_gift.posting_kind='online_intake','requests',v_requests);
END $$;

REVOKE ALL ON FUNCTION tenant_guard.set_contribution_approval_policy(uuid, text, text[], text[], text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_contribution_approval_policy(uuid, text, text[], text[], text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_contribution_change(uuid, uuid, text, jsonb, text, boolean, uuid, boolean) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.decide_contribution_change_request(uuid, uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_contribution_change_request(uuid, uuid, text, text, boolean) TO authenticated;

REVOKE ALL ON FUNCTION tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_contribution_change_approvals(uuid, uuid, boolean) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_contribution_approval_policy(p_mode text, p_stronger text[], p_suppressed text[], p_reason text, p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  RETURN tenant_guard.set_contribution_approval_policy(v_requested_tenant, p_mode, p_stronger, p_suppressed, p_reason, p_confirmed);
END $$;
ALTER FUNCTION public.set_contribution_approval_policy(text, text[], text[], text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_contribution_approval_policy(text, text[], text[], text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_contribution_approval_policy(text, text[], text[], text, boolean) TO authenticated;

CREATE FUNCTION public.request_contribution_change(p_gift_id uuid, p_action text, p_proposal jsonb, p_reason text, p_confirmed boolean, p_key uuid, p_direct boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  RETURN tenant_guard.request_contribution_change(v_requested_tenant, p_gift_id, p_action, p_proposal, p_reason, p_confirmed, p_key, p_direct);
END $$;
ALTER FUNCTION public.request_contribution_change(uuid, text, jsonb, text, boolean, uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_contribution_change(uuid, text, jsonb, text, boolean, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_contribution_change(uuid, text, jsonb, text, boolean, uuid, boolean) TO authenticated;

CREATE FUNCTION public.decide_contribution_change_request(p_request_id uuid, p_decision text, p_reason text, p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  RETURN tenant_guard.decide_contribution_change_request(v_requested_tenant, p_request_id, p_decision, p_reason, p_confirmed);
END $$;
ALTER FUNCTION public.decide_contribution_change_request(uuid, text, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_contribution_change_request(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_contribution_change_request(uuid, text, text, boolean) TO authenticated;

CREATE FUNCTION public.read_contribution_change_approvals(p_gift_id uuid, p_by_donation boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  RETURN tenant_guard.read_contribution_change_approvals(v_requested_tenant, p_gift_id, p_by_donation);
END $$;
ALTER FUNCTION public.read_contribution_change_approvals(uuid, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_contribution_change_approvals(uuid, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_contribution_change_approvals(uuid, boolean) TO authenticated;

COMMIT;

SELECT pg_catalog.pg_notify('pgrst', 'reload schema');
