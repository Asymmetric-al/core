-- Function and grant DDL locks catalog objects. SQL body validation can take ACCESS SHARE on referenced tables.
-- Existing financial rows are untouched.
-- Down: restore the previous application, then run rollback_20270124010000_wp8c2_parked_followups.sql.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Check the carried disputes while the original intake is locked.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);$before$;
 after_text constant text := $after$     IF EXISTS (
       SELECT 1 FROM public.gift_disputes q
        WHERE q.tenant_id=p_tenant_id AND q.donation_id=v_source AND q.provider_account_ref=v_account
          AND q.livemode=v_mode AND q.payment_intent_id=pi
        HAVING bool_or(q.currency IS DISTINCT FROM (obj->>'currency'))
            OR sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)>(obj->>'amount_received')::bigint
     ) THEN
       RAISE EXCEPTION 'The collection cannot cover its disputes.' USING ERRCODE='55000', HINT='PARKED_DISPUTE_EXPOSURE';
     END IF;
     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.parked_item_evidence(p_tenant uuid,p_kind text,p_id uuid)
RETURNS TABLE(event_id uuid,obj jsonb,source_id uuid,binding_id uuid)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $proof$
 WITH item AS (
   SELECT o.request_kind,o.donation_id,d.payment_account_binding_id,o.provider_account_ref,o.livemode,
          d.stripe_payment_intent_id AS bound_pi,o.request_params->>'payment_intent' AS cancel_pi,
          NULL::uuid AS case_event,NULL::text AS case_pi
     FROM public.donation_saga_outbox o
     JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    WHERE p_kind='operation' AND o.tenant_id=p_tenant AND o.id=p_id AND o.kind='provider_request'
      AND o.status IN ('parked','dead_letter') AND o.request_kind IN ('create_payment','cancel_payment')
   UNION ALL
   SELECT NULL,c.donation_id,d.payment_account_binding_id,coalesce(c.provider_account_ref,e.provider_account_id),
          coalesce(c.livemode,e.livemode),d.stripe_payment_intent_id,NULL,c.event_id,c.payment_object_id
     FROM public.payment_event_cases c
     LEFT JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id AND e.id=c.event_id
     LEFT JOIN public.donations d ON d.tenant_id=c.tenant_id AND d.id=c.donation_id
    WHERE p_kind='event_case' AND c.tenant_id=p_tenant AND c.id=p_id AND c.resolved_at IS NULL
      AND c.kind IN ('unmatched_payment','paid_after_abandon','paid_while_parked','operation_contradiction','amount_mismatch')
 )
 SELECT s.id,proof.obj,i.donation_id,coalesce(i.payment_account_binding_id,(
          SELECT b.id FROM public.payment_account_bindings b
          JOIN public.payment_provider_accounts a ON a.tenant_id=b.tenant_id AND a.provider_account_id=b.provider_account_ref
            AND a.livemode=b.livemode AND a.legal_entity_id=b.legal_entity_id
          WHERE b.tenant_id=p_tenant AND b.provider_account_ref=i.provider_account_ref AND b.livemode=i.livemode
          ORDER BY b.version DESC,b.id LIMIT 1))
   FROM item i
   JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant AND s.provider_account_id=i.provider_account_ref
    AND s.livemode=i.livemode AND s.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
    AND (s.id=i.case_event OR s.raw_payload#>>'{data,object,id}'=coalesce(i.case_pi,i.cancel_pi,i.bound_pi)
      OR (i.request_kind='create_payment' AND s.raw_payload#>>'{data,object,metadata,asym_operation}'=p_id::text
        AND s.raw_payload#>>'{data,object,metadata,asym_intake}'=i.donation_id::text))
   CROSS JOIN LATERAL (SELECT private.parked_payment_proof(p_tenant,s.id,i.provider_account_ref,i.livemode) AS obj) proof
  WHERE (i.case_event IS NULL OR s.id=i.case_event)
    AND CASE WHEN i.request_kind='create_payment' THEN
          (i.bound_pi IS NULL OR i.bound_pi=proof.obj->>'id')
          AND ((proof.obj#>>'{metadata,asym_operation}'=p_id::text AND proof.obj#>>'{metadata,asym_intake}'=i.donation_id::text)
            OR (i.bound_pi=proof.obj->>'id'
              AND coalesce(proof.obj#>>'{metadata,asym_operation}',p_id::text)=p_id::text
              AND coalesce(proof.obj#>>'{metadata,asym_intake}',i.donation_id::text)=i.donation_id::text))
        WHEN i.request_kind='cancel_payment' THEN
          i.cancel_pi=proof.obj->>'id' AND coalesce(proof.obj#>>'{metadata,asym_intake}',i.donation_id::text)=i.donation_id::text
        ELSE i.case_pi=proof.obj->>'id' AND (i.bound_pi IS NULL OR i.bound_pi=i.case_pi) END
    AND ((proof.obj->>'status'='succeeded' AND (proof.obj->>'amount_received')::bigint>0)
      OR (p_kind='operation' AND proof.obj->>'status'='canceled' AND (proof.obj->>'amount_received')::bigint=0))
  ORDER BY s.event_created_at DESC,s.id DESC LIMIT 1
$proof$;
REVOKE ALL ON FUNCTION private.parked_item_evidence(uuid,text,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION private.parked_item_evidence(uuid,text,uuid) TO tenant_guard;

-- Validate proof and operation identity before ordering the events.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 before_text constant text := $before$  LEFT JOIN LATERAL (
   SELECT s.id,s.raw_payload#>>'{data,object,id}' AS pi FROM public.stripe_connect_events s WHERE s.tenant_id=p_tenant
    AND s.provider_account_id=coalesce(o.provider_account_ref,c.provider_account_ref)
    AND s.livemode=coalesce(o.livemode,c.livemode) AND s.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
    AND ((s.raw_payload#>>'{data,object,metadata,asym_operation}'=o.id::text AND s.raw_payload#>>'{data,object,metadata,asym_intake}'=o.donation_id::text)
     OR s.raw_payload#>>'{data,object,id}'=coalesce(d.stripe_payment_intent_id,c.payment_object_id))
   ORDER BY s.event_created_at DESC,s.id DESC LIMIT 1
  ) proof ON o.request_kind IS DISTINCT FROM 'refund'
  CROSS JOIN LATERAL (SELECT private.parked_payment_proof(p_tenant,coalesce(c.event_id,proof.id),
    coalesce(o.provider_account_ref,c.provider_account_ref,e.provider_account_id),coalesce(o.livemode,c.livemode,e.livemode)) AS obj) verified$before$;
 after_text constant text := $after$  LEFT JOIN LATERAL (
   SELECT v.event_id AS id,v.obj->>'id' AS pi,v.obj FROM private.parked_item_evidence(p_tenant,p.kind,p.id) v
  ) proof ON true
  CROSS JOIN LATERAL (SELECT proof.obj) verified$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.parked_work_page(uuid,timestamp with time zone,uuid,integer)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Serialize a manual retry with changes to its original binding.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$AND o.request_kind='refund' FOR SHARE OF b;$before$;
 after_text constant text := $after$AND (o.request_kind='refund' OR p_action='retry') FOR SHARE OF b;$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

-- Match the worker's binding eligibility before requeueing or closing the repair case.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$   IF v_live_binding='disconnected' OR (op.first_sent_at IS NOT NULL AND clock_timestamp()+interval '900 seconds'>op.send_deadline) THEN$before$;
 after_text constant text := $after$   IF v_live_binding IS DISTINCT FROM 'active'
      AND (op.request_kind='refund' AND v_live_binding='restricted') IS NOT TRUE THEN
     RAISE EXCEPTION 'The original payment binding cannot retry this operation in its current state.' USING ERRCODE='55000', HINT='PARKED_BINDING_INACTIVE';
   END IF;
   IF (op.first_sent_at IS NOT NULL AND clock_timestamp()+interval '900 seconds'>op.send_deadline) THEN$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION private.parked_decision_operation(p_tenant uuid,p_account text,p_mode boolean,p_source uuid,p_object jsonb)
RETURNS uuid LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $owner$
 SELECT o.id FROM public.donation_saga_outbox o
  WHERE o.tenant_id=p_tenant AND o.provider_account_ref=p_account AND o.livemode=p_mode
    AND o.kind='provider_request' AND o.request_kind='create_payment' AND o.status IN ('parked','dead_letter')
    AND (o.id::text=p_object#>>'{metadata,asym_operation}' OR o.donation_id=p_source)
  ORDER BY o.id LIMIT 1
$owner$;
REVOKE ALL ON FUNCTION private.parked_decision_operation(uuid,text,boolean,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION private.parked_decision_operation(uuid,text,boolean,uuid,jsonb) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Use the same decision owner when resolving a case and displaying it.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$   IF p_kind='event_case' AND EXISTS(SELECT 1 FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id
    AND o.provider_account_ref=v_account AND o.livemode=v_mode AND o.request_kind='create_payment'
    AND (o.id::text=obj#>>'{metadata,asym_operation}' OR o.donation_id=v_source) AND o.status IN ('parked','dead_letter')) THEN$before$;
 after_text constant text := $after$   IF p_kind='event_case' AND private.parked_decision_operation(p_tenant_id,v_account,v_mode,v_source,obj) IS NOT NULL THEN$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Tell the queue where a linked decision must be made.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 before_text constant text := $before$   'evidenceStatus',verified.obj->>'status',$before$;
 after_text constant text := $after$   'decisionOperationId',CASE WHEN c.id IS NOT NULL THEN private.parked_decision_operation(p_tenant,
      coalesce(c.provider_account_ref,e.provider_account_id),coalesce(c.livemode,e.livemode),c.donation_id,verified.obj) END,
   'evidenceStatus',verified.obj->>'status',$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.parked_work_page(uuid,timestamp with time zone,uuid,integer)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- An abandoned create can leave several signed collections on one contradiction case.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.run_local_giving_reconciliation(uuid,uuid)'::regprocedure);
 before_text constant text := $before$       ) OR EXISTS (
         SELECT 1 FROM public.payment_repair_cases c$before$;
 after_text constant text := $after$       ) OR EXISTS (
         SELECT 1 FROM public.payment_event_cases c
         JOIN public.stripe_connect_events e ON e.tenant_id=c.tenant_id
          AND e.provider_account_id=p.provider_account_ref AND e.livemode=p.livemode
          AND e.processing_status='dead_letter' AND e.event_type='payment_intent.succeeded'
          AND e.processing_outcome->>'outcome'='operation_contradiction' AND e.processing_outcome->>'case_id'=c.id::text
         WHERE c.tenant_id=p.tenant_id AND c.donation_id=p.id AND c.kind='operation_contradiction'
           AND (private.parked_payment_proof(p.tenant_id,e.id,p.provider_account_ref,p.livemode)->>'amount_received')::bigint>0
           AND NOT EXISTS (SELECT 1 FROM public.parked_provider_resolutions r
             WHERE r.tenant_id=p.tenant_id AND r.source_donation_id=p.id AND r.source_donation_id<>r.donation_id
               AND r.outcome='adopted' AND r.provider_account_ref=e.provider_account_id AND r.livemode=e.livemode
               AND r.payment_object_id=e.raw_payload#>>'{data,object,id}')
       ) OR EXISTS (
         SELECT 1 FROM public.payment_repair_cases c$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.run_local_giving_reconciliation(uuid,uuid)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

CREATE FUNCTION tenant_guard.parked_allocation_destinations(p_tenant uuid,p_kind text,p_id uuid,p_generation integer,p_event uuid,p_target text,p_candidates uuid[])
RETURNS uuid[] LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $choices$
DECLARE ctx tenant_guard.command_context; choice record;
BEGIN
 ctx:=tenant_guard.begin_human_command(p_tenant,'contributions.use_provider_actions');
 IF tenant_guard.request_assignment_id() IS NULL THEN RAISE EXCEPTION 'Select an assignment' USING ERRCODE='42501'; END IF;
 PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.use_provider_actions');
 IF (p_kind IN ('operation','event_case') AND p_id IS NOT NULL AND p_event IS NOT NULL AND p_generation>=0
   AND p_target IN ('fund','missionary') AND cardinality(p_candidates) BETWEEN 1 AND 100) IS NOT TRUE THEN
   RAISE EXCEPTION 'Invalid allocation lookup' USING ERRCODE='22023';
 END IF;
 SELECT b.legal_entity_id,proof.obj->>'currency' AS currency INTO choice
   FROM private.parked_item_evidence(ctx.tenant_id,p_kind,p_id) proof
   JOIN public.payment_account_bindings b ON b.tenant_id=ctx.tenant_id AND b.id=proof.binding_id
  WHERE proof.event_id=p_event AND proof.obj->>'status'='succeeded'
    AND ARRAY['amount','currency'] <@ private.parked_visible_fields()
    AND ((p_kind='operation' AND EXISTS (SELECT 1 FROM public.donation_saga_outbox o
           WHERE o.tenant_id=ctx.tenant_id AND o.id=p_id AND o.request_kind='create_payment'
             AND private.parked_operation_generation(ctx.tenant_id,o.id,o.attempt_count)=p_generation)
          AND NOT private.parked_checkout_matches(ctx.tenant_id,proof.source_id,p_event,proof.obj))
       OR (p_kind='event_case' AND p_generation=0 AND private.parked_decision_operation(ctx.tenant_id,
            b.provider_account_ref,b.livemode,proof.source_id,proof.obj) IS NULL));
 IF NOT FOUND THEN RAISE EXCEPTION 'Item or evidence unavailable' USING ERRCODE='P0002'; END IF;
 IF p_target='fund' THEN
   RETURN ARRAY(SELECT f.id FROM public.funds f WHERE f.tenant_id=ctx.tenant_id AND f.id=ANY(p_candidates)
     AND f.legal_entity_id=choice.legal_entity_id AND f.is_active AND f.public_visibility<>'hidden'
     AND NOT f.is_reserved_fee_cover AND f.currency=choice.currency);
 END IF;
 RETURN ARRAY(SELECT m.id FROM public.missionaries m WHERE m.tenant_id=ctx.tenant_id AND m.id=ANY(p_candidates)
   AND m.legal_entity_id=choice.legal_entity_id);
END $choices$;
REVOKE ALL ON FUNCTION tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[]) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[]) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.parked_allocation_destinations(p_kind text,p_id uuid,p_generation integer,p_event uuid,p_target text,p_candidates uuid[])
RETURNS uuid[] LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $choices$
 SELECT tenant_guard.parked_allocation_destinations(authz.request_tenant_id(),p_kind,p_id,p_generation,p_event,p_target,p_candidates)
$choices$;
REVOKE ALL ON FUNCTION public.parked_allocation_destinations(text,uuid,integer,uuid,text,uuid[]) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION public.parked_allocation_destinations(text,uuid,integer,uuid,text,uuid[]) TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Distinguish a stale queue item from an evidence refusal.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$THEN RAISE EXCEPTION 'Item changed' USING ERRCODE='55000'; END IF;$before$;
 after_text constant text := $after$THEN RAISE EXCEPTION 'Item changed' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED'; END IF;$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

-- Distinguish a stale queue item from an evidence refusal.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$RAISE EXCEPTION 'Event is unavailable for retry' USING ERRCODE='55000';$before$;
 after_text constant text := $after$RAISE EXCEPTION 'Event is unavailable for retry' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED';$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

-- Distinguish a stale queue item from an evidence refusal.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$ ELSIF p_generation<>0 OR p_action<>'adopt' OR EXISTS(SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NOT NULL) THEN$before$;
 after_text constant text := $after$ ELSIF p_generation<>0 OR EXISTS(SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Case changed' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED';
 ELSIF p_action<>'adopt' THEN$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

-- Both conflicts are stale; an exact decision replay still returns its stored outcome.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000';$before$;
 after_text constant text := $after$RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED';$after$;
 anchor text;
 at_pos integer;
BEGIN
 FOREACH anchor IN ARRAY ARRAY['EXCEPTION WHEN data_exception THEN ', 'AND prior.donation_id IS DISTINCT FROM v_source)) THEN '] LOOP
   at_pos := strpos(body,anchor||before_text);
   IF at_pos=0 OR strpos(substr(body,at_pos+length(anchor||before_text)),anchor||before_text)>0 THEN
     RAISE EXCEPTION 'Unexpected decision conflict in tenant_guard.resolve_parked_provider_work';
   END IF;
   body := replace(body,anchor||before_text,anchor||after_text);
 END LOOP;
 EXECUTE body;
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst,'reload schema';
COMMIT;
