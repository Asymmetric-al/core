-- Down for 20270357387000_al3702_settle_provider_message.sql.
-- Messages a person settled stay finished ('ignored'), with their decision in
-- public.parked_provider_resolutions. One that is being tried again goes on as Giving's own work.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
 change record; definition text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('private.retry_identified_refunds()',
   $old$     next_attempt_at=pg_catalog.clock_timestamp(),
     max_attempts=greatest(e.max_attempts,e.process_attempts+1)$old$,
   $new$     next_attempt_at=pg_catalog.clock_timestamp()$new$),
  ('private.unposted_refund_cash(uuid,uuid,text,uuid)',
   $old$OR e.processing_outcome?'unidentified_refund' OR e.processing_outcome?'review_retry')$old$,
   $new$OR e.processing_outcome?'unidentified_refund')$new$),
  ('private.reviewed_open_dispute_events(uuid,uuid)',
   $old$   AND (e.processing_outcome->>'outcome'='needs_review' OR e.processing_outcome ? 'review_retry') AND e.event_type LIKE 'charge.dispute.%'$old$,
   $new$   AND e.processing_outcome->>'outcome'='needs_review' AND e.event_type LIKE 'charge.dispute.%'$new$),
  ('private.claim_deferred_event(uuid,uuid,text)',
   $old$ -- A person settled a later message that already told how this refund or dispute ended.
 IF EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array'
      THEN e.raw_payload#>'{data,object,refunds,data}' ELSE jsonb_build_array(e.raw_payload#>'{data,object}') END) m
     WHERE coalesce(m->>'status','') NOT IN ('failed','canceled')
       AND private.settled_final_message(p_tenant,e.provider_account_id,e.livemode,m->>'id',e.event_created_at) IS NOT NULL) THEN
   IF e.event_type='charge.refunded' THEN RETURN terminal||private.stop_deferred_event(p_tenant,p_event,false); END IF;
   UPDATE public.stripe_connect_events v SET processing_status='ignored',processed_at=clock_timestamp(),updated_at=clock_timestamp(),
     processing_outcome=v.processing_outcome||jsonb_build_object('outcome','settled_by_later_message','awaiting_stage',false,
       'reconciled_by',private.settled_final_message(p_tenant,e.provider_account_id,e.livemode,e.raw_payload#>>'{data,object,id}',e.event_created_at))
    WHERE v.tenant_id=p_tenant AND v.id=p_event;
   PERFORM private.finish_message_tasks(p_tenant,p_event,(e.processing_outcome->>'donation_id')::uuid,
     'A later message, settled by a person, already told how this ended. Nothing changed on a gift.');
   RETURN terminal;
 END IF;

 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF recovery$old$,
   $new$ pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF recovery$new$),
  ('private.payment_event_cases_rules()',
   $old$  -- A case that only fell with a settled message opens again when its payment gets a gift.
  IF OLD.resolution = 'dismissed' AND OLD.resolution_details ? 'settled_event_id' AND NEW.resolved_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF OLD.resolved_at IS NOT NULL AND (NEW IS NOT DISTINCT FROM OLD) IS NOT TRUE THEN$old$,
   $new$  IF OLD.resolved_at IS NOT NULL AND (NEW IS NOT DISTINCT FROM OLD) IS NOT TRUE THEN$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$   'message',CASE WHEN stopped.message IS NOT NULL THEN jsonb_strip_nulls(
      (stopped.message-ARRAY['donation','payment','identifies','core','amount','currency','giftAmount','giftCurrency'])||jsonb_build_object(
      'core',CASE WHEN stopped.message?'core' THEN jsonb_build_object('state',stopped.message#>'{core,state}','sameGift',stopped.message#>'{core,sameGift}',
        'amount',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message#>'{core,amount}' END,
        'currency',CASE WHEN 'currency'=ANY(v.fields) THEN stopped.message#>'{core,currency}' END) END,
      'amount',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'amount' END,
      'currency',CASE WHEN 'currency'=ANY(v.fields) THEN stopped.message->'currency' END,
      'giftAmount',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'giftAmount' END,
      'giftCurrency',CASE WHEN 'currency'=ANY(v.fields) THEN stopped.message->'giftCurrency' END)) END,
   'donationId',coalesce(o.donation_id,c.donation_id),$old$,
   $new$   'donationId',coalesce(o.donation_id,c.donation_id),$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$  UNION ALL
  (SELECT 'event',m.event_id,m.received_at FROM private.stopped_provider_messages(p_tenant,p_before,p_id,p_limit+1) m)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED$old$,
   $new$  ORDER BY created_at DESC,id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$  CROSS JOIN LATERAL (SELECT proof.obj) verified
  LEFT JOIN LATERAL (SELECT private.stopped_provider_message(p_tenant,p.id) AS message WHERE p.kind='event') stopped ON true$old$,
   $new$  CROSS JOIN LATERAL (SELECT proof.obj) verified$new$),
  ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)',
   $old$   IF p_event IS NULL AND p_lines IS NOT NULL THEN
     RETURN private.decide_provider_message(ctx,p_id,p_generation,p_action,reason,p_lines);
   END IF;
   IF p_action<>'retry' OR p_event IS NOT NULL OR p_lines IS NOT NULL THEN$old$,
   $new$   IF p_action<>'retry' OR p_event IS NOT NULL OR p_lines IS NOT NULL THEN$new$)
 ) AS v(target,old_text,new_text) LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   IF length(definition)-length(replace(definition,change.old_text,''))<>length(change.old_text) THEN
     RAISE EXCEPTION 'Unexpected % text',change.target;
   END IF;
   EXECUTE replace(definition,change.old_text,change.new_text);
 END LOOP;
END $patch$;

REVOKE UPDATE(stripe_refund_ids) ON public.donations FROM tenant_guard;
DROP TRIGGER IF EXISTS finish_dead_letter_task ON public.stripe_connect_events;
DROP TRIGGER IF EXISTS return_settled_messages ON public.donations;
DROP FUNCTION IF EXISTS private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb);
DROP FUNCTION IF EXISTS private.stopped_provider_message(uuid,uuid);
DROP FUNCTION IF EXISTS private.payment_known_to_core(uuid,text,boolean,text,text);
DROP FUNCTION IF EXISTS private.refund_message_cause(public.stripe_connect_events,uuid,jsonb);
DROP FUNCTION IF EXISTS private.stopped_provider_messages(uuid,timestamptz,uuid,integer);
DROP FUNCTION IF EXISTS private.provider_message_stopped(public.stripe_connect_events);
DROP FUNCTION IF EXISTS private.return_settled_messages();
DROP FUNCTION IF EXISTS private.finish_dead_letter_task();
DROP FUNCTION IF EXISTS private.finish_message_tasks(uuid,uuid,uuid,text);
DROP FUNCTION IF EXISTS private.settled_final_message(uuid,text,boolean,text,timestamptz);

COMMIT;
