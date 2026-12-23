-- Rollback of 20270356710000_al2896_second_approver_amount.sql (AL-2896).
-- Roll back the application first: its settings screen calls the functions this
-- file drops. Restores the six commands and the body of
-- tenant_guard.set_contribution_approval_policy, and drops the amount: each
-- organization then follows its mode alone. Requests that wait keep waiting.
BEGIN;
SET LOCAL lock_timeout='5s';
DROP FUNCTION public.read_contribution_approval_policy();
DROP FUNCTION public.set_contribution_approval_policy(text,text[],text[],text,boolean,bigint,text);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.request_gift_refund(uuid,uuid,bigint,jsonb,uuid,text,boolean)'::regprocedure;
  before_1 constant text := $old$RETURN private.reserve_direct_refund(ctx,$old$;
  after_1 constant text := $new$RETURN private.reserve_posted_refund(ctx,$new$;
  before_2 constant text := $old$private.posted_change_needs_approval(p_tenant_id,'refund',p_gift_id,p_amount,p_command)$old$;
  after_2 constant text := $new$private.posted_action_needs_approval(p_tenant_id,'refund')$new$;
  definition text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_1),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_1,after_1);
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_2),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_2,after_2);
  EXECUTE definition;
END $patch$;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.correct_posted_gift(uuid,uuid,integer,uuid,text,jsonb,text,boolean)'::regprocedure;
  before_1 constant text := $old$ judged:=private.posted_action_revision(p_tenant_id,p_gift_id);
 IF private.posted_change_needs_approval(p_tenant_id,p_action,p_gift_id,private.proposed_cents(p_proposal),p_command) THEN RETURN jsonb_build_object('status','approval_required'); END IF;
 IF p_revision>judged THEN RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001'; END IF;$old$;
  after_1 constant text := $new$ IF private.posted_action_needs_approval(p_tenant_id,p_action) THEN RETURN jsonb_build_object('status','approval_required'); END IF;$new$;
  before_2 constant text := $old$DECLARE ctx tenant_guard.command_context; reason text; id uuid; judged integer;$old$;
  after_2 constant text := $new$DECLARE ctx tenant_guard.command_context; reason text; id uuid;$new$;
  definition text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_1),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_1,after_1);
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_2),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_2,after_2);
  EXECUTE definition;
END $patch$;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean)'::regprocedure;
  before_1 constant text := $old$p_command,p_action,p_proposal,reason,true);
   IF result->>'status'='approval_required' THEN RAISE EXCEPTION 'Gift changed' USING ERRCODE='40001'; END IF;
 END IF;$old$;
  after_1 constant text := $new$p_command,p_action,p_proposal,reason,true);
 END IF;$new$;
  before_2 constant text := $old$result:=private.reserve_direct_refund(ctx,$old$;
  after_2 constant text := $new$result:=private.reserve_posted_refund(ctx,$new$;
  before_3 constant text := $old$private.posted_change_needs_approval(p_tenant_id,p_action,p_gift_id,private.proposed_cents(p_proposal),p_command)$old$;
  after_3 constant text := $new$private.posted_action_needs_approval(p_tenant_id,p_action)$new$;
  definition text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_1),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_1,after_1);
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_2),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_2,after_2);
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_3),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_3,after_3);
  EXECUTE definition;
END $patch$;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure;
  before_1 constant text := $old$private.posted_change_needs_approval(v_ctx.tenant_id,p_action,p_gift_id,private.proposed_cents(p_proposal),p_key)$old$;
  after_1 constant text := $new$private.posted_action_needs_approval(v_ctx.tenant_id,p_action)$new$;
  definition text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_1),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_1,after_1);
  EXECUTE definition;
END $patch$;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.preview_posted_gift_split(uuid,uuid,integer,text,bigint)'::regprocedure;
  before_1 constant text := $old$private.posted_change_needs_approval(ctx.tenant_id,p_action,p_gift_id,p_amount_cents,NULL)$old$;
  after_1 constant text := $new$private.posted_action_needs_approval(ctx.tenant_id,p_action)$new$;
  definition text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_1),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_1,after_1);
  EXECUTE definition;
END $patch$;
DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure;
  before_1 constant text := $old$'revision', private.posted_action_revision(v_ctx.tenant_id,v_gift.id),
    'approval', private.posted_gift_approval_facts(v_ctx.tenant_id,v_gift.id,'contributions.run_refunds'=ANY(v_caps))
      || pg_catalog.jsonb_build_object('canChange','contributions.manage_settings'=ANY(v_caps)),$old$;
  after_1 constant text := $new$'revision', private.posted_action_revision(v_ctx.tenant_id,v_gift.id),$new$;
  before_2 constant text := $old$private.posted_change_needs_approval(v_ctx.tenant_id,a.action,v_gift.id,CASE a.action WHEN 'refund' THEN 1 END,NULL)$old$;
  after_2 constant text := $new$private.posted_action_needs_approval(v_ctx.tenant_id,a.action)$new$;
  definition text := pg_catalog.pg_get_functiondef(routine);
BEGIN
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_1),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_1,after_1);
  IF pg_catalog.array_length(pg_catalog.string_to_array(definition,before_2),1) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %',routine;
  END IF;
  definition := pg_catalog.replace(definition,before_2,after_2);
  EXECUTE definition;
END $patch$;
CREATE OR REPLACE FUNCTION tenant_guard.set_contribution_approval_policy(p_tenant_id uuid,p_mode text,p_stronger text[],p_suppressed text[],p_reason text,p_confirmed boolean)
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
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_ctx.tenant_id::text,2896));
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
DROP FUNCTION tenant_guard.read_contribution_approval_policy(uuid);
DROP FUNCTION tenant_guard.save_contribution_approval_policy(uuid,text,text[],text[],text,boolean,bigint,boolean,text);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.reserve_direct_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer);
DROP FUNCTION private.posted_change_needs_approval(uuid,text,uuid,bigint,uuid);
DROP FUNCTION private.posted_correction_was_written(uuid,uuid,uuid);
DROP FUNCTION private.posted_gift_approval_facts(uuid,uuid,boolean);
DROP FUNCTION private.posted_gift_refunded_cents(uuid,uuid);
DROP FUNCTION private.posted_gift_present_cents(uuid,uuid);
DROP FUNCTION private.proposed_cents(jsonb);
DROP FUNCTION private.contribution_approval_policy_revision(uuid);
DROP FUNCTION private.contribution_approval_policy_was_chosen(uuid);
ALTER TABLE public.contribution_approval_policies
  DROP CONSTRAINT contribution_approval_policies_second_approver_amount_check,
  DROP COLUMN second_approver_amount_cents;
NOTIFY pgrst, 'reload schema';
COMMIT;
