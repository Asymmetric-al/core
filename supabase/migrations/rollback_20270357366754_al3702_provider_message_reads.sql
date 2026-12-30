-- Down for 20270357366754_al3702_provider_message_reads.sql.
-- Gives back the former texts. The answers were the same, so no row changes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.payment_known_to_core(uuid,text,boolean,text,text)',
   $old$    AND v.processing_status IN ('received','processing','failed')
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
  OR EXISTS (SELECT 1 FROM public.stripe_connect_events v WHERE v.tenant_id=p_tenant_id
    AND v.processing_status='dead_letter'
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
$old$,
   $new$    AND v.processing_status IN ('received','processing','failed','dead_letter')
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$o.tenant_id=c.tenant_id AND o.processing_status='deferred'
        AND o.processing_status NOT IN ('processed','ignored')
        AND (o.event_type LIKE 'charge.refund%' OR o.event_type LIKE 'refund.%' OR o.event_type LIKE 'charge.dispute.%')
$old$,
   $new$o.tenant_id=c.tenant_id AND o.processing_status='deferred'
$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$AND v.livemode=e.livemode AND v.processing_status='deferred' AND v.processing_outcome ? 'unidentified_refund'
     AND v.processing_status NOT IN ('processed','ignored')
     AND (v.event_type LIKE 'charge.refund%' OR v.event_type LIKE 'refund.%' OR v.event_type LIKE 'charge.dispute.%')
$old$,
   $new$AND v.livemode=e.livemode AND v.processing_status='deferred' AND v.processing_outcome ? 'unidentified_refund'
$new$),
  ('private.retry_identified_refunds()',
   $old$   AND e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
   AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
   AND e.processing_outcome->>'outcome'='needs_review'
$old$,
   $new$   AND e.processing_status='deferred' AND e.processing_outcome->>'outcome'='needs_review'
$new$),
  ('private.unposted_refund_cash(uuid,uuid,text,uuid)',
   $old$e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
     AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
     AND (e.processing_outcome->>'outcome'='needs_review'$old$,
   $new$e.processing_status='deferred' AND (e.processing_outcome->>'outcome'='needs_review'$new$),
  ('private.finish_message_tasks(uuid,uuid,uuid,text)',
   $old$     JOIN public.stripe_connect_events v ON v.tenant_id=l.tenant_id AND v.id::text=l.record_id
       AND v.id=ANY(ARRAY(SELECT CASE WHEN pg_catalog.pg_input_is_valid(k.record_id,'uuid') THEN k.record_id::uuid END
         FROM public.mission_control_task_links k WHERE k.tenant_id=p_tenant_id AND k.task_id=v_task.id AND k.record_type='stripe_connect_event'))$old$,
   $new$     JOIN public.stripe_connect_events v ON v.tenant_id=l.tenant_id AND v.id::text=l.record_id$new$),
  ('private.deferred_payment_task(uuid,uuid,uuid,text)',
   $old$       AND prior.livemode=v_event.livemode AND prior.processing_status='deferred' AND prior.processing_status NOT IN ('processed','ignored')
       AND (prior.event_type LIKE 'charge.refund%' OR prior.event_type LIKE 'refund.%' OR prior.event_type LIKE 'charge.dispute.%')
$old$,
   $new$       AND prior.livemode=v_event.livemode AND prior.processing_status='deferred'
$new$),
  ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)',
   $old$l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
        AND s.id=ANY(ARRAY(SELECT CASE WHEN pg_catalog.pg_input_is_valid(k.record_id,'uuid') THEN k.record_id::uuid END
          FROM public.mission_control_task_links k WHERE k.tenant_id=p_tenant_id AND k.task_id=task AND k.record_type='stripe_connect_event'))
$old$,
   $new$l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$l JOIN public.stripe_connect_events s ON s.id=ANY(ARRAY(SELECT CASE WHEN pg_catalog.pg_input_is_valid(k.record_id,'uuid') THEN k.record_id::uuid END
     FROM public.mission_control_task_links k WHERE k.tenant_id=p_tenant_id AND k.task_id=task AND k.record_type='stripe_connect_event'))
   AND s.id::text=l.record_id AND$old$,
   $new$l JOIN public.stripe_connect_events s ON s.id::text=l.record_id AND$new$)
 ) AS v(target,old_text,new_text) LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   IF length(definition)-length(replace(definition,change.old_text,''))<>length(change.old_text) THEN
     RAISE EXCEPTION 'Unexpected % text',change.target;
   END IF;
   -- Only its owner may replace a function, and those of tenant_guard have their own.
   IF starts_with(change.target,'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
   EXECUTE replace(definition,change.old_text,change.new_text);
   RESET ROLE;
 END LOOP;
END $patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
