-- EXPAND-EXCEPTION: patches single statements of six tenant_guard commands on their installed definitions and replaces the body of tenant_guard.set_contribution_approval_policy, keeping every signature, owner, mark and grant the running release calls; the one REVOKE removes only this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2896
-- AL-2896: an organization may name an amount above which a second, different
-- person approves a refund or a high-risk correction.
--
-- openspec/contracts/contribution-operations.md (founder amendment of
-- 2026-11-30). contribution_approval_policies.second_approver_amount_cents is
-- the amount; NULL, the value of every present row, means none. It is not
-- large_gift_threshold_cents, which holds an incoming gift for review.
--
-- 1. private.posted_change_needs_approval asks the present rule first
--    (private.posted_action_needs_approval, under its lock) and then the amount.
--    Above the amount the rule is that of separation_of_duties, so a suppressed
--    gate stays suppressed. Above means strictly more. Money compared:
--      refund             this refund, what was refunded or is on its way, and
--                         refund requests that wait, all on the same gift. A
--                         request for more than the gift has left cannot be
--                         carried out and does not count
--      amount_correction  the larger of the present and the corrected amount
--      other corrections  the present amount of the gift
--    A donor relink and an anonymity correction move no money. The amount is in
--    US dollars, as large_gift_threshold_cents is; a gift in any other currency
--    needs the second person (as private.money_large_gift_hold holds it).
-- 2. Two changes of one gift may be judged at the same time, before either holds
--    the gift. private.reserve_direct_refund judges the total again after
--    private.reserve_posted_refund took the locks of the gift, and
--    correct_posted_gift refuses a revision newer than the one it judged. Both
--    answer 40001: the caller reads the gift again. No lock order changes.
-- 3. set_contribution_approval_policy gets a second form that also takes the
--    amount and the revision of the policy the person reviewed. The form the
--    running release calls keeps the amount that is saved.
-- 4. read_contribution_approval_policy answers the settings screen.
--
-- No row is changed, and a request that waits is neither run nor cancelled.
-- Locks: ACCESS EXCLUSIVE on contribution_approval_policies (one row per
-- organization) for the column and its check.
-- Recovery probe: SELECT to_regprocedure('private.posted_change_needs_approval(uuid,text,uuid,bigint,uuid)') IS NOT NULL;
-- One transaction; it runs again only after its rollback.
-- Down: rollback_20270356710000_al2896_second_approver_amount.sql.
BEGIN;
SET LOCAL lock_timeout='5s';

ALTER TABLE public.contribution_approval_policies ADD COLUMN second_approver_amount_cents bigint;
ALTER TABLE public.contribution_approval_policies ADD CONSTRAINT contribution_approval_policies_second_approver_amount_check
  CHECK (second_approver_amount_cents IS NULL OR second_approver_amount_cents>0) NOT VALID;
ALTER TABLE public.contribution_approval_policies VALIDATE CONSTRAINT contribution_approval_policies_second_approver_amount_check;
GRANT SELECT (second_approver_amount_cents),INSERT (second_approver_amount_cents),UPDATE (second_approver_amount_cents)
  ON public.contribution_approval_policies TO tenant_guard;

CREATE FUNCTION private.proposed_cents(p_proposal jsonb)
RETURNS bigint LANGUAGE sql IMMUTABLE PARALLEL SAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT CASE WHEN pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number' AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$'
   THEN (p_proposal->>'amountCents')::bigint END
$$;

CREATE FUNCTION private.posted_gift_present_cents(p_tenant uuid,p_gift uuid)
RETURNS bigint LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT (g.amount+coalesce((SELECT pg_catalog.sum(e.amount_delta_cents) FROM public.posted_gift_entries e
   WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id),0))::bigint
 FROM public.posted_gifts g WHERE g.tenant_id=p_tenant AND g.id=p_gift
$$;

-- A refund staff started has a reservation, and one the provider reported has a
-- gift_refunds row. The refund_id joins the two, so none is counted twice.
CREATE FUNCTION private.posted_gift_refunded_cents(p_tenant uuid,p_gift uuid)
RETURNS bigint LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT (coalesce((SELECT pg_catalog.sum(f.amount) FROM public.posted_gifts g
     JOIN private.gift_refunds f ON f.tenant_id=g.tenant_id AND f.donation_id=g.donation_id
     WHERE g.tenant_id=p_tenant AND g.id=p_gift AND f.state IN ('pending','confirmed')),0)
  +coalesce((SELECT pg_catalog.sum(r.amount) FROM private.posted_refund_reservations r
     WHERE r.tenant_id=p_tenant AND r.posted_gift_id=p_gift AND r.state<>'released'
       AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
         AND f.donation_id=r.donation_id AND f.refund_id=r.refund_id)),0)
  +coalesce((SELECT pg_catalog.sum(private.proposed_cents(c.payload)) FROM public.contribution_correction_requests c
     WHERE c.tenant_id=p_tenant AND c.posted_gift_id=p_gift AND c.action_type='refund' AND c.status='decision_pending'
       AND private.proposed_cents(c.payload)<=(SELECT private.available_dispute_cents(g.tenant_id,g.donation_id,NULL,NULL,NULL)
         FROM public.posted_gifts g WHERE g.tenant_id=p_tenant AND g.id=p_gift)),0))::bigint
$$;

-- tenant_guard does not read posted_gift_successors, so this runs as its owner,
-- as private.posted_action_revision does.
CREATE FUNCTION private.posted_correction_was_written(p_tenant uuid,p_gift uuid,p_command uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
 SELECT EXISTS (SELECT 1 FROM public.posted_gift_successors s WHERE s.tenant_id=p_tenant AND p_tenant=authz.request_tenant_id()
   AND s.posted_gift_id=p_gift AND s.command_id=p_command)
$$;

CREATE FUNCTION private.posted_change_needs_approval(p_tenant uuid,p_action text,p_gift uuid,p_amount bigint,p_command uuid)
RETURNS boolean LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_limit bigint; v_currency text; v_moved bigint;
BEGIN
 IF private.posted_action_needs_approval(p_tenant,p_action) THEN RETURN true; END IF;
 SELECT p.second_approver_amount_cents INTO v_limit FROM public.contribution_approval_policies p
  WHERE p.tenant_id=p_tenant AND NOT p_action=ANY(p.suppressed_gates);
 IF v_limit IS NULL OR p_action NOT IN ('refund','amount_correction','fund_correction','designation_correction','payment_state_correction','imported_void') THEN
   RETURN false;
 END IF;
 -- The same command again moves no more money. The writer refuses a key that
 -- comes back with another change.
 IF (p_action='refund' AND EXISTS (SELECT 1 FROM private.posted_refund_reservations r
     WHERE r.tenant_id=p_tenant AND r.posted_gift_id=p_gift AND r.command_id=p_command))
   OR (p_action<>'refund' AND private.posted_correction_was_written(p_tenant,p_gift,p_command)) THEN RETURN false; END IF;
 SELECT g.currency INTO v_currency FROM public.posted_gifts g WHERE g.tenant_id=p_tenant AND g.id=p_gift;
 IF v_currency IS DISTINCT FROM 'usd' THEN RETURN true; END IF;
 v_moved:=CASE p_action
   WHEN 'refund' THEN private.posted_gift_refunded_cents(p_tenant,p_gift)+coalesce(p_amount,0)
   WHEN 'amount_correction' THEN greatest(private.posted_gift_present_cents(p_tenant,p_gift),p_amount)
   ELSE private.posted_gift_present_cents(p_tenant,p_gift) END;
 RETURN coalesce(v_moved>v_limit,true);
END $$;

CREATE FUNCTION private.reserve_direct_refund(ctx tenant_guard.command_context,p_gift uuid,p_amount bigint,p_lines jsonb,p_command uuid,p_reason text,p_revision integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_repeated boolean; v_result jsonb;
BEGIN
 v_repeated:=EXISTS (SELECT 1 FROM private.posted_refund_reservations r
   WHERE r.tenant_id=ctx.tenant_id AND r.posted_gift_id=p_gift AND r.command_id=p_command);
 v_result:=private.reserve_posted_refund(ctx,p_gift,p_amount,p_lines,p_command,p_reason,p_revision);
 IF NOT v_repeated AND private.posted_change_needs_approval(ctx.tenant_id,'refund',p_gift,0,NULL) THEN
   RAISE EXCEPTION 'Gift changed' USING ERRCODE='40001';
 END IF;
 RETURN v_result;
END $$;

-- The refunded total holds other people's waiting requests. It is told only where
-- an amount is set, and only to a person who may refund.
CREATE FUNCTION private.posted_gift_approval_facts(p_tenant uuid,p_gift uuid,p_may_refund boolean)
RETURNS jsonb LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT pg_catalog.jsonb_build_object('ownershipMode',coalesce(p.ownership_mode,'one_approver'),
   'stronger',pg_catalog.to_jsonb(coalesce(p.stronger_approval_categories,'{}'::text[])),
   'suppressed',pg_catalog.to_jsonb(coalesce(p.suppressed_gates,'{}'::text[])),
   'secondApproverAmountCents',p.second_approver_amount_cents,
   'giftCents',private.posted_gift_present_cents(p_tenant,p_gift),
   'refundedCents',CASE WHEN p_may_refund AND p.second_approver_amount_cents IS NOT NULL
     THEN private.posted_gift_refunded_cents(p_tenant,p_gift) END)
 FROM (VALUES (true)) one(present)
 LEFT JOIN public.contribution_approval_policies p ON p.tenant_id=p_tenant
$$;

CREATE FUNCTION private.contribution_approval_policy_revision(p_tenant uuid)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT coalesce((SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
     p.ownership_mode,p.stronger_approval_categories,p.suppressed_gates,p.second_approver_amount_cents)::text,'UTF8')),'hex')
   FROM public.contribution_approval_policies p WHERE p.tenant_id=p_tenant),'none')
$$;

-- tenant_guard writes audit_logs and does not read it, so this runs as its owner
-- and answers one yes or no about the organization the transaction entered.
CREATE FUNCTION private.contribution_approval_policy_was_chosen(p_tenant uuid)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF (pg_catalog.current_setting('app.current_tenant_id',true)=p_tenant::text) IS NOT TRUE THEN
   RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE='42501';
 END IF;
 RETURN EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.tenant_id=p_tenant AND a.resource_id=p_tenant::text
   AND a.action='contribution_approval_policy_set');
END $$;

REVOKE ALL ON FUNCTION private.proposed_cents(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.proposed_cents(jsonb) TO tenant_guard;
REVOKE ALL ON FUNCTION private.posted_gift_present_cents(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_gift_present_cents(uuid,uuid) TO tenant_guard;
REVOKE ALL ON FUNCTION private.posted_gift_refunded_cents(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_gift_refunded_cents(uuid,uuid) TO tenant_guard;
REVOKE ALL ON FUNCTION private.posted_correction_was_written(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_correction_was_written(uuid,uuid,uuid) TO tenant_guard;
REVOKE ALL ON FUNCTION private.posted_change_needs_approval(uuid,text,uuid,bigint,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_change_needs_approval(uuid,text,uuid,bigint,uuid) TO tenant_guard;
REVOKE ALL ON FUNCTION private.reserve_direct_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.reserve_direct_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer) TO tenant_guard;
REVOKE ALL ON FUNCTION private.posted_gift_approval_facts(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_gift_approval_facts(uuid,uuid,boolean) TO tenant_guard;
REVOKE ALL ON FUNCTION private.contribution_approval_policy_revision(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.contribution_approval_policy_revision(uuid) TO tenant_guard;
REVOKE ALL ON FUNCTION private.contribution_approval_policy_was_chosen(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.contribution_approval_policy_was_chosen(uuid) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
CREATE FUNCTION tenant_guard.save_contribution_approval_policy(p_tenant_id uuid,p_mode text,p_stronger text[],p_suppressed text[],p_reason text,p_confirmed boolean,p_second_approver_amount_cents bigint,p_keep_amount boolean,p_revision text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_actions text[];
  v_amount bigint;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'contributions.manage_settings');
  v_amount := p_second_approver_amount_cents;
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
  IF p_keep_amount IS NULL OR v_amount NOT BETWEEN 1 AND 999999999999999 THEN
    RAISE EXCEPTION 'Enter an amount above zero, or none.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_ctx.tenant_id::text,2896));
  IF NOT p_keep_amount AND p_revision IS DISTINCT FROM private.contribution_approval_policy_revision(v_ctx.tenant_id) THEN
    RAISE EXCEPTION 'Approval policy changed.' USING ERRCODE='40001';
  END IF;
  INSERT INTO public.contribution_approval_policies(tenant_id,ownership_mode,stronger_approval_categories,suppressed_gates,second_approver_amount_cents,updated_by)
  VALUES(v_ctx.tenant_id,p_mode,p_stronger,p_suppressed,CASE WHEN NOT p_keep_amount THEN v_amount END,v_ctx.actor_id)
  ON CONFLICT(tenant_id) DO UPDATE SET ownership_mode=EXCLUDED.ownership_mode,
    stronger_approval_categories=EXCLUDED.stronger_approval_categories,suppressed_gates=EXCLUDED.suppressed_gates,
    second_approver_amount_cents=CASE WHEN p_keep_amount THEN contribution_approval_policies.second_approver_amount_cents
      ELSE EXCLUDED.second_approver_amount_cents END,
    updated_by=EXCLUDED.updated_by,updated_at=pg_catalog.now()
  RETURNING second_approver_amount_cents INTO v_amount;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(v_ctx.tenant_id,v_ctx.actor_id,'contribution_approval_policy_set','contribution_approval_policy',v_ctx.tenant_id::text,
    pg_catalog.jsonb_build_object('mode',p_mode,'stronger',p_stronger,'suppressed',p_suppressed,'second_approver_amount_cents',v_amount,
      'reason_sha256',pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_reason,'UTF8')),'hex')));
  RETURN pg_catalog.jsonb_build_object('ownershipMode',p_mode,'stronger',p_stronger,'suppressed',p_suppressed,'secondApproverAmountCents',v_amount,
    'revision',private.contribution_approval_policy_revision(v_ctx.tenant_id));
END $$;
REVOKE ALL ON FUNCTION tenant_guard.save_contribution_approval_policy(uuid,text,text[],text[],text,boolean,bigint,boolean,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.save_contribution_approval_policy(uuid,text,text[],text[],text,boolean,bigint,boolean,text) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.set_contribution_approval_policy(p_tenant_id uuid,p_mode text,p_stronger text[],p_suppressed text[],p_reason text,p_confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path='' AS $$
BEGIN
  PERFORM tenant_guard.begin_human_command(p_tenant_id,'contributions.manage_settings');
  RETURN tenant_guard.save_contribution_approval_policy(p_tenant_id,p_mode,p_stronger,p_suppressed,p_reason,p_confirmed,NULL,true,NULL);
END $$;

CREATE FUNCTION tenant_guard.read_contribution_approval_policy(p_tenant_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE v_ctx tenant_guard.command_context; v_policy record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'contributions.manage_settings');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.manage_settings');
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended(v_ctx.tenant_id::text,2896));
  SELECT p.ownership_mode,p.stronger_approval_categories,p.suppressed_gates,p.second_approver_amount_cents INTO v_policy
    FROM public.contribution_approval_policies p WHERE p.tenant_id=v_ctx.tenant_id;
  RETURN pg_catalog.jsonb_build_object(
    'ownershipMode',coalesce(v_policy.ownership_mode,'one_approver'),
    'stronger',pg_catalog.to_jsonb(coalesce(v_policy.stronger_approval_categories,'{}'::text[])),
    'suppressed',pg_catalog.to_jsonb(coalesce(v_policy.suppressed_gates,'{}'::text[])),
    'secondApproverAmountCents',v_policy.second_approver_amount_cents,
    'source',CASE WHEN v_policy.ownership_mode IS NULL THEN 'default'
      WHEN private.contribution_approval_policy_was_chosen(v_ctx.tenant_id) THEN 'chosen' ELSE 'not_chosen' END,
    'approvers',(SELECT pg_catalog.count(DISTINCT m.user_id) FROM authz.memberships m WHERE m.tenant_id=v_ctx.tenant_id
      AND m.role='staff' AND m.is_active AND m.revoked_at IS NULL
      AND 'contributions.approve_corrections'=ANY(authz.assignment_capabilities(m.id))),
    'waiting',(SELECT pg_catalog.count(*) FROM public.contribution_correction_requests r
      WHERE r.tenant_id=v_ctx.tenant_id AND r.posted_gift_id IS NOT NULL AND r.status='decision_pending'),
    'revision',private.contribution_approval_policy_revision(v_ctx.tenant_id));
END $$;
REVOKE ALL ON FUNCTION tenant_guard.read_contribution_approval_policy(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_contribution_approval_policy(uuid) TO authenticated;

DO $patch$
DECLARE
  routine constant regprocedure := 'tenant_guard.request_gift_refund(uuid,uuid,bigint,jsonb,uuid,text,boolean)'::regprocedure;
  before_1 constant text := $old$private.posted_action_needs_approval(p_tenant_id,'refund')$old$;
  after_1 constant text := $new$private.posted_change_needs_approval(p_tenant_id,'refund',p_gift_id,p_amount,p_command)$new$;
  before_2 constant text := $old$RETURN private.reserve_posted_refund(ctx,$old$;
  after_2 constant text := $new$RETURN private.reserve_direct_refund(ctx,$new$;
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
  before_1 constant text := $old$DECLARE ctx tenant_guard.command_context; reason text; id uuid;$old$;
  after_1 constant text := $new$DECLARE ctx tenant_guard.command_context; reason text; id uuid; judged integer;$new$;
  before_2 constant text := $old$ IF private.posted_action_needs_approval(p_tenant_id,p_action) THEN RETURN jsonb_build_object('status','approval_required'); END IF;$old$;
  after_2 constant text := $new$ judged:=private.posted_action_revision(p_tenant_id,p_gift_id);
 IF private.posted_change_needs_approval(p_tenant_id,p_action,p_gift_id,private.proposed_cents(p_proposal),p_command) THEN RETURN jsonb_build_object('status','approval_required'); END IF;
 IF p_revision>judged THEN RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001'; END IF;$new$;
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
  before_1 constant text := $old$private.posted_action_needs_approval(p_tenant_id,p_action)$old$;
  after_1 constant text := $new$private.posted_change_needs_approval(p_tenant_id,p_action,p_gift_id,private.proposed_cents(p_proposal),p_command)$new$;
  before_2 constant text := $old$result:=private.reserve_posted_refund(ctx,$old$;
  after_2 constant text := $new$result:=private.reserve_direct_refund(ctx,$new$;
  before_3 constant text := $old$p_command,p_action,p_proposal,reason,true);
 END IF;$old$;
  after_3 constant text := $new$p_command,p_action,p_proposal,reason,true);
   IF result->>'status'='approval_required' THEN RAISE EXCEPTION 'Gift changed' USING ERRCODE='40001'; END IF;
 END IF;$new$;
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
  before_1 constant text := $old$private.posted_action_needs_approval(v_ctx.tenant_id,p_action)$old$;
  after_1 constant text := $new$private.posted_change_needs_approval(v_ctx.tenant_id,p_action,p_gift_id,private.proposed_cents(p_proposal),p_key)$new$;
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
  before_1 constant text := $old$private.posted_action_needs_approval(ctx.tenant_id,p_action)$old$;
  after_1 constant text := $new$private.posted_change_needs_approval(ctx.tenant_id,p_action,p_gift_id,p_amount_cents,NULL)$new$;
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
  before_1 constant text := $old$private.posted_action_needs_approval(v_ctx.tenant_id,a.action)$old$;
  after_1 constant text := $new$private.posted_change_needs_approval(v_ctx.tenant_id,a.action,v_gift.id,CASE a.action WHEN 'refund' THEN 1 END,NULL)$new$;
  before_2 constant text := $old$'revision', private.posted_action_revision(v_ctx.tenant_id,v_gift.id),$old$;
  after_2 constant text := $new$'revision', private.posted_action_revision(v_ctx.tenant_id,v_gift.id),
    'approval', private.posted_gift_approval_facts(v_ctx.tenant_id,v_gift.id,'contributions.run_refunds'=ANY(v_caps))
      || pg_catalog.jsonb_build_object('canChange','contributions.manage_settings'=ANY(v_caps)),$new$;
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
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_contribution_approval_policy(p_mode text,p_stronger text[],p_suppressed text[],p_reason text,p_confirmed boolean,p_second_approver_amount_cents bigint,p_revision text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  RETURN tenant_guard.save_contribution_approval_policy(v_requested_tenant,p_mode,p_stronger,p_suppressed,p_reason,p_confirmed,p_second_approver_amount_cents,false,p_revision);
END $$;
REVOKE ALL ON FUNCTION public.set_contribution_approval_policy(text,text[],text[],text,boolean,bigint,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.set_contribution_approval_policy(text,text[],text[],text,boolean,bigint,text) TO authenticated;

CREATE FUNCTION public.read_contribution_approval_policy()
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
  v_requested_tenant uuid := authz.request_tenant_id();
BEGIN
  IF v_requested_tenant IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  RETURN tenant_guard.read_contribution_approval_policy(v_requested_tenant);
END $$;
REVOKE ALL ON FUNCTION public.read_contribution_approval_policy() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.read_contribution_approval_policy() TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
