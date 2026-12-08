-- Restore the previous parked-work rules. Existing decisions and financial records are retained.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Both conflicts are stale; an exact decision replay still returns its stored outcome.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED';$before$;
 after_text constant text := $after$RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000';$after$;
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

-- Distinguish a stale queue item from an evidence refusal.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$ ELSIF p_generation<>0 OR EXISTS(SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NOT NULL) THEN
   RAISE EXCEPTION 'Case changed' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED';
 ELSIF p_action<>'adopt' THEN$before$;
 after_text constant text := $after$ ELSIF p_generation<>0 OR p_action<>'adopt' OR EXISTS(SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id AND c.id=p_id AND c.resolved_at IS NOT NULL) THEN$after$;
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
 before_text constant text := $before$RAISE EXCEPTION 'Event is unavailable for retry' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED';$before$;
 after_text constant text := $after$RAISE EXCEPTION 'Event is unavailable for retry' USING ERRCODE='55000';$after$;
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
 before_text constant text := $before$THEN RAISE EXCEPTION 'Item changed' USING ERRCODE='55000', HINT='PARKED_GENERATION_CHANGED'; END IF;$before$;
 after_text constant text := $after$THEN RAISE EXCEPTION 'Item changed' USING ERRCODE='55000'; END IF;$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.parked_allocation_destinations(text,uuid,integer,uuid,text,uuid[]);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.parked_allocation_destinations(uuid,text,uuid,integer,uuid,text,uuid[]);

-- An abandoned create can leave several signed collections on one contradiction case.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.run_local_giving_reconciliation(uuid,uuid)'::regprocedure);
 before_text constant text := $before$       ) OR EXISTS (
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
         SELECT 1 FROM public.payment_repair_cases c$before$;
 after_text constant text := $after$       ) OR EXISTS (
         SELECT 1 FROM public.payment_repair_cases c$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.run_local_giving_reconciliation(uuid,uuid)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Tell the queue where a linked decision must be made.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 before_text constant text := $before$   'decisionOperationId',CASE WHEN c.id IS NOT NULL THEN private.parked_decision_operation(p_tenant,
      coalesce(c.provider_account_ref,e.provider_account_id),coalesce(c.livemode,e.livemode),c.donation_id,verified.obj) END,
   'evidenceStatus',verified.obj->>'status',$before$;
 after_text constant text := $after$   'evidenceStatus',verified.obj->>'status',$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.parked_work_page(uuid,timestamp with time zone,uuid,integer)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Use the same decision owner when resolving a case and displaying it.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$   IF p_kind='event_case' AND private.parked_decision_operation(p_tenant_id,v_account,v_mode,v_source,obj) IS NOT NULL THEN$before$;
 after_text constant text := $after$   IF p_kind='event_case' AND EXISTS(SELECT 1 FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id
    AND o.provider_account_ref=v_account AND o.livemode=v_mode AND o.request_kind='create_payment'
    AND (o.id::text=obj#>>'{metadata,asym_operation}' OR o.donation_id=v_source) AND o.status IN ('parked','dead_letter')) THEN$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.parked_decision_operation(uuid,text,boolean,uuid,jsonb);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Match the worker's binding eligibility before requeueing or closing the repair case.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$   IF v_live_binding IS DISTINCT FROM 'active'
      AND (op.request_kind='refund' AND v_live_binding='restricted') IS NOT TRUE THEN
     RAISE EXCEPTION 'The original payment binding cannot retry this operation in its current state.' USING ERRCODE='55000', HINT='PARKED_BINDING_INACTIVE';
   END IF;
   IF (op.first_sent_at IS NOT NULL AND clock_timestamp()+interval '900 seconds'>op.send_deadline) THEN$before$;
 after_text constant text := $after$   IF v_live_binding='disconnected' OR (op.first_sent_at IS NOT NULL AND clock_timestamp()+interval '900 seconds'>op.send_deadline) THEN$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

-- Serialize a manual retry with changes to its original binding.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$AND (o.request_kind='refund' OR p_action='retry') FOR SHARE OF b;$before$;
 after_text constant text := $after$AND o.request_kind='refund' FOR SHARE OF b;$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- Validate proof and operation identity before ordering the events.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
 before_text constant text := $before$  LEFT JOIN LATERAL (
   SELECT v.event_id AS id,v.obj->>'id' AS pi,v.obj FROM private.parked_item_evidence(p_tenant,p.kind,p.id) v
  ) proof ON true
  CROSS JOIN LATERAL (SELECT proof.obj) verified$before$;
 after_text constant text := $after$  LEFT JOIN LATERAL (
   SELECT s.id,s.raw_payload#>>'{data,object,id}' AS pi FROM public.stripe_connect_events s WHERE s.tenant_id=p_tenant
    AND s.provider_account_id=coalesce(o.provider_account_ref,c.provider_account_ref)
    AND s.livemode=coalesce(o.livemode,c.livemode) AND s.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
    AND ((s.raw_payload#>>'{data,object,metadata,asym_operation}'=o.id::text AND s.raw_payload#>>'{data,object,metadata,asym_intake}'=o.donation_id::text)
     OR s.raw_payload#>>'{data,object,id}'=coalesce(d.stripe_payment_intent_id,c.payment_object_id))
   ORDER BY s.event_created_at DESC,s.id DESC LIMIT 1
  ) proof ON o.request_kind IS DISTINCT FROM 'refund'
  CROSS JOIN LATERAL (SELECT private.parked_payment_proof(p_tenant,coalesce(c.event_id,proof.id),
    coalesce(o.provider_account_ref,c.provider_account_ref,e.provider_account_id),coalesce(o.livemode,c.livemode,e.livemode)) AS obj) verified$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.parked_work_page(uuid,timestamp with time zone,uuid,integer)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

DROP FUNCTION private.parked_item_evidence(uuid,text,uuid);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Check the carried disputes while the original intake is locked.
DO $edit$
DECLARE body text := pg_catalog.pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
 before_text constant text := $before$     IF EXISTS (
       SELECT 1 FROM public.gift_disputes q
        WHERE q.tenant_id=p_tenant_id AND q.donation_id=v_source AND q.provider_account_ref=v_account
          AND q.livemode=v_mode AND q.payment_intent_id=pi
        HAVING bool_or(q.currency IS DISTINCT FROM (obj->>'currency'))
            OR sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)>(obj->>'amount_received')::bigint
     ) THEN
       RAISE EXCEPTION 'The collection cannot cover its disputes.' USING ERRCODE='55000', HINT='PARKED_DISPUTE_EXPOSURE';
     END IF;
     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);$before$;
 after_text constant text := $after$     v_target:=private.parked_held_collection(p_tenant_id,v_source,v_binding,v_proof,obj,p_lines);$after$;
 at_pos integer := strpos(body,before_text);
BEGIN
 IF at_pos=0 OR strpos(substr(body,at_pos+length(before_text)),before_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
 END IF;
 EXECUTE replace(body,before_text,after_text);
END $edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst,'reload schema';
COMMIT;
