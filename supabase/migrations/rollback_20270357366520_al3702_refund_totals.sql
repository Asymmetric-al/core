-- Down for 20270357366520_al3702_refund_totals.sql.
-- Totals that Giving ended by itself stay processed, and those that came back stay on the list.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DROP TRIGGER IF EXISTS follow_refund_totals ON private.gift_refunds;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$ IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
   -- The message is never read now. An earlier failure it tells still counts for the totals.
   PERFORM private.keep_earliest_failure(ctx.tenant_id,p_event_id,(message->>'donation')::uuid,m.refund)
     FROM jsonb_array_elements(CASE WHEN e.event_type<>'charge.refunded' THEN jsonb_build_array(e.raw_payload#>'{data,object}')
       WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array' THEN e.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) m(refund);
 END IF;
 PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$old$,
   $new$ PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ELSE 'failed' END,last_event_id=p_event,
   earliest_failure_event_id=CASE WHEN status<>'succeeded' THEN p_event END
$old$,
   $new$ELSE 'failed' END,last_event_id=p_event
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
   PERFORM private.keep_earliest_failure(p_tenant,p_event,p_donation,p_object);
$old$,
   $new$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$   IF status='succeeded' AND (r.signed_success_event_id IS NULL OR private.message_told_earlier(p_tenant,p_event,r.signed_success_event_id))
$old$,
   $new$   IF status='succeeded' AND r.signed_success_event_id IS NULL
$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     WHEN wait_again THEN 'waiting_for_evidence' WHEN total IS NOT NULL THEN 'total_explained' ELSE 'applied' END)
     ||CASE WHEN total IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('total',total) END,
   next_attempt_at$old$,
   $new$     WHEN wait_again THEN 'waiting_for_evidence' ELSE 'applied' END),
   next_attempt_at$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     ELSE
       total:=private.refund_total_explained(p_tenant_id,p_event_id,intake);
       wait_again:=wait_again OR total IS NULL;
     END IF;
   END IF;
   IF NOT wait_again AND NOT review THEN PERFORM private.finish_refund_totals(p_tenant_id,p_event_id,intake); END IF;$old$,
   $new$     ELSE
       wait_again:=true;
     END IF;
   END IF;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$reinstated_cents bigint; reinstated_ids text[]; total text;$old$,
   $new$reinstated_cents bigint; reinstated_ids text[];$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$'amount','currency','giftAmount','giftCurrency','countedRefunds','otherRefunds','returnedBy'])||jsonb_build_object(
      'countedRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'countedRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'countedRefunds') f) END,
      'otherRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'otherRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'otherRefunds') f) END,
      'returnedBy',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'returnedBy' ELSE (stopped.message->'returnedBy')-'amount' END,$old$,
   $new$'amount','currency','giftAmount','giftCurrency'])||jsonb_build_object($new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$   'giftAmount',d.amount,'giftCurrency',d.currency,'countedRefunds',counted->'counted','otherRefunds',counted->'others','returnedBy',e.processing_outcome->'returned_by',$old$,
   $new$   'giftAmount',d.amount,'giftCurrency',d.currency,$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$     IF cause IS NULL THEN
       IF private.refund_total_explained(p_tenant_id,p_event_id,d.id) IS NOT NULL THEN cause:='ready';
       ELSIF jsonb_typeof(obj#>'{refunds,data}') IS DISTINCT FROM 'array' THEN
         counted:=private.refund_total_fit(p_tenant_id,p_event_id,d.id);
         IF counted IS NOT NULL THEN settle:='refunds_fit'; END IF;
       END IF;
     END IF;
     cause:=coalesce(cause,'total_incomplete');$old$,
   $new$     cause:=coalesce(cause,'total_incomplete');$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$     -- in it, but only when a message had called it paid by then.
     SELECT v.held INTO fit FROM private.refund_total_readings(p_tenant_id,p_event_id,d.id) v;
$old$,
   $new$     -- in it, but only when a message had called it paid by then.
$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$recorded_at timestamptz; result jsonb; stage uuid; fit record; counted jsonb;$old$,
   $new$recorded_at timestamptz; result jsonb; stage uuid;$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$OR fit.held) IS TRUE THEN$old$,
   $new$OR (SELECT sum(f.amount)=v_amount AND min(f.currency)=v_currency AND max(f.currency)=v_currency FROM private.gift_refunds f
             WHERE f.tenant_id=p_tenant_id AND f.donation_id=d.id AND f.account=e.provider_account_id AND f.livemode=e.livemode
               AND (f.state='confirmed' OR (f.state='failed' AND EXISTS (SELECT 1 FROM public.stripe_connect_events l
                 WHERE l.tenant_id=f.tenant_id AND l.id=f.last_event_id AND l.event_created_at>e.event_created_at))) AND EXISTS (
                 SELECT 1 FROM public.stripe_connect_events l
                 CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN l.event_type='charge.refunded' THEN
                     CASE WHEN jsonb_typeof(l.raw_payload#>'{data,object,refunds,data}')='array' THEN l.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END
                   ELSE jsonb_build_array(l.raw_payload#>'{data,object}') END) m
                  WHERE l.tenant_id=f.tenant_id AND l.id IN (f.first_event_id,f.last_event_id,f.signed_success_event_id) AND m->>'id'=f.refund_id
                    AND ((l.event_created_at<=e.event_created_at AND (f.state='confirmed' OR m->>'status'='succeeded'))
                      OR (f.state='confirmed' AND jsonb_typeof(m->'created')='number' AND m->>'created' ~ '^[0-9]{1,12}$'
                      AND (m->>'created')::bigint<=extract(epoch FROM e.event_created_at)))))) IS TRUE THEN$new$)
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

DROP FUNCTION private.follow_refund_totals();
DROP FUNCTION private.finish_refund_totals(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_explained(uuid,uuid,uuid);
DROP FUNCTION private.keep_earliest_failure(uuid,uuid,uuid,jsonb);
DROP FUNCTION private.later_refund_totals(uuid,uuid);
DROP FUNCTION private.message_told_earlier(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_fit(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_readings(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_known(uuid,uuid,uuid);
ALTER TABLE private.gift_refunds DROP COLUMN earliest_failure_event_id;

COMMIT;
