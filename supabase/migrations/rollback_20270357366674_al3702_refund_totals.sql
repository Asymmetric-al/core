-- Down for 20270357366674_al3702_refund_totals.sql.
-- Maintenance only, while newest. Drain provider deliveries, staff commands
-- and workers first. With refund evidence, keep the ledger row and repair
-- forward. The old rules could release held cash or accept a stale decision.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.stripe_connect_events, private.posted_refund_reservations IN SHARE MODE;
LOCK TABLE private.gift_refunds IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
 IF pg_catalog.row_security_active('public.stripe_connect_events'::regclass)
    OR pg_catalog.row_security_active('private.gift_refunds'::regclass)
    OR pg_catalog.row_security_active('private.posted_refund_reservations'::regclass) THEN
   RAISE EXCEPTION 'Rollback requires visibility of refund evidence for every organization.'
     USING ERRCODE='42501';
 END IF;
 IF EXISTS (SELECT FROM private.gift_refunds)
    OR EXISTS (SELECT FROM private.posted_refund_reservations WHERE state='held' OR read_answer IS NOT NULL)
    OR EXISTS (SELECT FROM public.stripe_connect_events
               WHERE event_type LIKE 'refund.%' OR event_type LIKE 'charge.refund%') THEN
   RAISE EXCEPTION 'Refund evidence exists. Keep the refund rules and repair forward.'
     USING ERRCODE='55000';
 END IF;
END $guard$;

DO $cash$
DECLARE change record; definition text; target_function text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.record_parked_refund_read(uuid,uuid,integer,jsonb)',
   $old$          -- Older callers omitted the key even when they saw a charge.
          || CASE WHEN f?'charge' THEN jsonb_build_object('charge',f->'charge','created',f->'created')
                  ELSE '{}'::jsonb END
          || CASE WHEN jsonb_typeof(f->'metadata')='object' AND f->'metadata'?'asym_operation'$old$,
   $new$          || CASE WHEN jsonb_typeof(f->'metadata')='object' AND f->'metadata'?'asym_operation'$new$),
  ('private.record_parked_refund_read(uuid,uuid,integer,jsonb)',
   $old$AND (NOT f?'account' OR f->>'account'=work.provider_account_ref)
        AND (NOT f?'charge' OR f->'charge'='null'::jsonb OR f->>'charge' ~ '^ch_[A-Za-z0-9]+$')
        AND (NOT f?'created' OR (jsonb_typeof(f->'created')='number' AND f->>'created' ~ '^[0-9]{1,12}$'))$old$,
   $new$AND (NOT f?'account' OR f->>'account'=work.provider_account_ref)$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$e.event_created_at,e.processing_status IN ('processed','ignored'),$old$,
   $new$e.event_created_at,e.processing_status='processed',$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$AND (x.processing_status='processed' OR (
       x.processing_status='ignored' AND x.processing_outcome->>'settled_as'='already_recorded'
       AND x.event_type IN ('refund.created','refund.updated','charge.refund.updated')))
     AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id$old$,
   $new$AND x.processing_status='processed' AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$SELECT kept.id FROM private.gift_refunds f
       CROSS JOIN LATERAL (VALUES (f.signed_success_event_id),(f.total_success_event_id)) AS kept(id)
       WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND kept.id IS NOT NULL$old$,
   $new$SELECT f.signed_success_event_id FROM private.gift_refunds f
       WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.signed_success_event_id IS NOT NULL$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$AND (e.processing_status IN ('received','processing','failed','deferred','dead_letter','processed')
              OR (e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'))$old$,
   $new$AND e.processing_status IN ('received','processing','failed','deferred','dead_letter','processed')$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$OR (terminal.event_created_at>s.observed_at
             AND (((e.charge_id=s.charge_id OR EXISTS (
                  SELECT FROM reported hit
                   WHERE hit.refund_id=e.refund_id AND hit.cents=e.cents
                     AND hit.refund_status='succeeded' AND hit.charge_id=s.charge_id))
                AND (e.created_seconds IS NOT NULL OR e.observed_at<=s.observed_at OR EXISTS (
                  SELECT FROM reported hit
                   WHERE hit.refund_id=e.refund_id AND hit.cents=e.cents
                     AND hit.refund_status='succeeded'
                     AND hit.created_seconds<=extract(epoch FROM s.observed_at))))
               -- A complete read for this payment can fill either missing
               -- field of a posted refund, subject to the same conflicts above.
               OR (f.posted AND (e.charge_id IS NULL OR e.created_seconds IS NULL) AND EXISTS (
                 SELECT FROM read_members
                 WHERE read_at>=s.observed_at
                 GROUP BY operation_id,read_count
                 HAVING to_jsonb(count(*))=read_count
                   AND sum((member->>'amount')::bigint)=s.charge_total
                   -- Earlier reads discarded both fields. Only a new read can
                   -- distinguish omitted evidence from a known contradiction.
                   AND bool_and(member ?& ARRAY['charge','created']
                     AND (member->>'charge' IS NULL OR member->>'charge'=s.charge_id)
                     AND (member->>'created' IS NULL OR (read_created<=extract(epoch FROM s.observed_at)) IS TRUE))
                   AND bool_or(member->>'id'=e.refund_id AND member->'amount'=to_jsonb(e.cents)))))$old$,
   $new$OR (terminal.event_created_at>s.observed_at$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$WHERE e.succeeded AND (e.charge_id IS NULL OR e.charge_id=s.charge_id)
           -- A list supplies its charge even when the member omitted it.
           -- Neither that inference nor a duplicate can override retained evidence.
           AND NOT EXISTS (
             SELECT FROM evidence known
             WHERE known.refund_id=e.refund_id AND known.cents=e.cents
               AND (known.charge_id<>s.charge_id OR known.created_seconds>extract(epoch FROM s.observed_at)))
           AND NOT EXISTS (
             SELECT FROM reported other
             WHERE other.refund_id=e.refund_id AND other.cents=e.cents
               -- A message about a different charge cannot displace a fully
               -- identified direct success. Matching failures count above.
               AND (e.charge_id IS NULL OR e.created_seconds IS NULL OR e.charge_total IS NOT NULL)
               AND (other.charge_id<>s.charge_id OR other.created_seconds>extract(epoch FROM s.observed_at)))
           AND NOT EXISTS (
             SELECT FROM read_members
             WHERE member->>'id'=e.refund_id AND member->'amount'=to_jsonb(e.cents)
               AND (member->>'charge'<>s.charge_id
                 OR (member->>'created' IS NOT NULL AND (read_created IS NULL
                   OR read_created>extract(epoch FROM s.observed_at) OR read_created<>e.created_seconds))))$old$,
   $new$WHERE e.succeeded AND (e.charge_id IS NULL OR e.charge_id=s.charge_id)$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$     ), failures AS MATERIALIZED (
       SELECT * FROM reported WHERE refund_status IN ('failed','canceled')
     ), read_members AS MATERIALIZED (
       -- The adopted success is stored separately from the other successes.
       SELECT proof.operation_id,proof.read_answer->'count' AS read_count,
         (proof.read_answer->>'observed_at')::timestamptz AS read_at,member,
         -- Before this migration an adopted refund kept its unvalidated date.
         CASE WHEN jsonb_typeof(member->'created')='number' AND member->>'created' ~ '^[0-9]{1,12}$'
           THEN (member->>'created')::bigint END AS read_created
       FROM private.posted_refund_reservations proof
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(proof.read_answer->'observed_succeeded')='array'
           THEN proof.read_answer->'observed_succeeded' ELSE '[]'::jsonb END
         || CASE WHEN proof.read_answer#>>'{refund,status}'='succeeded'
           THEN jsonb_build_array(jsonb_build_object('created',null)||(proof.read_answer->'refund'))
           ELSE '[]'::jsonb END
       ) AS member
       WHERE proof.tenant_id=d.tenant_id AND proof.donation_id=d.id
         AND proof.read_answer->'complete'='true'::jsonb
         AND proof.read_answer->>'account'=d.provider_account_ref
         AND proof.read_answer->>'payment_intent'=d.stripe_payment_intent_id
     ), gaps AS ($old$,
   $new$     ), gaps AS ($new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$e.event_created_at AS observed_at,
         CASE WHEN item->>'created' ~ '^[0-9]{1,12}$' THEN (item->>'created')::bigint END AS created_seconds,
         (item->>'amount')::bigint AS cents$old$,
   $new$e.event_created_at AS observed_at,
         (item->>'amount')::bigint AS cents$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$OR (e.event_type<>'refund.failed' AND item->>'status' IN ('failed','canceled'))
           OR (item->>'status'='succeeded' AND e.event_type<>'refund.failed'
             AND (e.processing_status='processed' OR (e.processing_status='ignored' AND e.event_type<>'charge.refunded'))))$old$,
   $new$OR (e.event_type<>'refund.failed' AND item->>'status' IN ('failed','canceled')))$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$     ), reported AS MATERIALIZED (
       -- Reuse the signed messages for this payment. A third success can
       -- carry a creation date absent from both retained success messages.
       SELECT item->>'id' AS refund_id, item->>'status' AS refund_status,$old$,
   $new$     ), failures AS MATERIALIZED (
       -- Signed failure or cancellation events recorded for this charge exclude
       -- the refund ID from explaining snapshots at or after the failure even
       -- when a page omits refunds.data or omits that ID.
       SELECT item->>'id' AS refund_id,$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$f.failure_tracked_from_start AND terminal.id=f.earliest_failure_event_id$old$,
   $new$terminal.id=f.last_event_id$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$AND newer.raw_payload#>'{data,object,refunds,has_more}'='false'::jsonb
             AND jsonb_typeof(newer.raw_payload#>'{data,object,refunds,data}')='array'
             -- Old reads discarded the charge. A list for one charge cannot
             -- rule out a payment-wide observation with no retained scope.
             AND obs?'charge'
             AND (obs->>'charge' IS NULL OR obs->>'charge'=newer.raw_payload#>>'{data,object,id}')
             AND private.refund_list_stands(d.tenant_id,d.id,newer.id)$old$,
   $new$AND newer.raw_payload#>'{data,object,refunds,has_more}'='false'::jsonb$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$CASE WHEN e.event_type='charge.refunded' AND obj->>'currency'=d.currency
       AND (e.processing_status<>'processed' OR (jsonb_typeof(obj#>'{refunds,data}')='array'
         AND private.refund_list_stands(d.tenant_id,d.id,e.id)
         AND (NOT (obj->'refunds'?'has_more') OR obj#>'{refunds,has_more}'='false'::jsonb)))$old$,
   $new$CASE WHEN e.event_type='charge.refunded' AND obj->>'currency'=d.currency$new$)
 ) AS v(target,old_text,new_text) ORDER BY v.target LOOP
   IF target_function IS DISTINCT FROM change.target THEN
     IF target_function IS NOT NULL THEN EXECUTE definition; END IF;
     target_function:=change.target;
     definition:=pg_catalog.pg_get_functiondef(target_function::regprocedure);
   END IF;
   IF length(definition)-length(replace(definition,change.old_text,''))<>length(change.old_text) THEN
     RAISE EXCEPTION 'Unexpected % text',change.target;
   END IF;
   definition:=replace(definition,change.old_text,change.new_text);
 END LOOP;
 EXECUTE definition;
END $cash$;

DO $opening$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.gift_refund_answers(private.gift_refunds)',
   $old$e.id IN (p_refund.first_event_id, p_refund.last_event_id,
                      p_refund.signed_success_event_id, p_refund.total_success_event_id,
                      p_refund.earliest_failure_event_id)$old$,
   $new$e.id IN (p_refund.first_event_id, p_refund.last_event_id,
                      p_refund.signed_success_event_id)$new$),
  ('private.accounting_gift_changes_since(uuid,uuid,date)',
   $old$AND (o.provider_created_at AT TIME ZONE v_zone)::DATE >= p_from
              -- One observation can cover several failures. Keep it unless every
              -- failed refund on that event was already reported before the opening.
              AND NOT EXISTS (
                SELECT 1
                  FROM private.gift_refunds AS r
                  LEFT JOIN public.stripe_connect_events AS f
                    ON f.tenant_id = r.tenant_id AND f.id = r.earliest_failure_event_id
                   AND f.provider_account_id = r.account AND f.livemode = r.livemode
                 WHERE r.tenant_id = o.tenant_id AND r.donation_id = o.donation_id
                   AND r.last_event_id = o.event_id AND r.state = 'failed'
                HAVING pg_catalog.bool_and(
                  ((f.event_created_at AT TIME ZONE v_zone)::DATE < p_from) IS TRUE))$old$,
   $new$AND (o.provider_created_at AT TIME ZONE v_zone)::DATE >= p_from$new$)
 ) AS v(target,old_text,new_text) LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   IF length(definition)-length(replace(definition,change.old_text,''))<>length(change.old_text) THEN
     RAISE EXCEPTION 'Unexpected % text',change.target;
   END IF;
   EXECUTE replace(definition,change.old_text,change.new_text);
 END LOOP;
END $opening$;

DROP TRIGGER IF EXISTS follow_refund_totals ON private.gift_refunds;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE change record; definition text; edit text[];
BEGIN
 FOR change IN SELECT v.target,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$ -- The command has locked the event and handled replays. A failure may hold the gift
 -- and need this ended total back. Reject stale work before waiting for any more locks.
 IF e.event_type='charge.refunded' AND e.processing_status IN ('processed','ignored') THEN
   RAISE EXCEPTION 'Message changed' USING ERRCODE='55000',HINT='PARKED_GENERATION_CHANGED';
 END IF;
 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF p_choice?'identify' THEN$old$,
   $new$ pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF p_choice?'identify' THEN$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$ IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
   -- Keep the identity of each confirmed refund which could count only
   -- because the person was looking at today's balance. Never use this
   -- private evidence to settle another total or to post a refund.
   IF e.event_type='charge.refunded' THEN
     UPDATE public.stripe_connect_events v SET processing_outcome=v.processing_outcome||jsonb_build_object(
       'held_refunds',coalesce((SELECT jsonb_agg(k.refund_id ORDER BY k.refund_id)
         FROM private.refund_total_known(ctx.tenant_id,p_event_id,(message->>'donation')::uuid) k
         WHERE k.state='confirmed' AND k.made AND NOT k.paid AND k.same_charge IS NOT FALSE),'[]'::jsonb))
      WHERE v.tenant_id=ctx.tenant_id AND v.id=p_event_id;
   END IF;
   -- A settled message will not run through the reducer. Retain its
   -- validated evidence and reconcile only after the whole list.
   PERFORM private.keep_refund_dates(ctx.tenant_id,p_event_id,(message->>'donation')::uuid,m.refund)
     FROM jsonb_array_elements(CASE WHEN e.event_type<>'charge.refunded' THEN jsonb_build_array(e.raw_payload#>'{data,object}')
       WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array' THEN e.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) m(refund);
   PERFORM private.finish_refund_totals(ctx.tenant_id,p_event_id,(message->>'donation')::uuid);
 END IF;
 PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$old$,
   $new$ PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ELSE 'failed' END,last_event_id=p_event,
   total_success_event_id=CASE WHEN status='succeeded' THEN p_event ELSE f.total_success_event_id END,
   earliest_failure_event_id=CASE WHEN status<>'succeeded' THEN p_event END,
   failure_tracked_from_start=status<>'succeeded' AND p_event IS NOT NULL
$old$,
   $new$ELSE 'failed' END,last_event_id=p_event
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
   PERFORM private.keep_refund_dates(p_tenant,p_event,p_donation,p_object);
$old$,
   $new$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$     -- A duplicate can have the creation time while another names the charge.
     -- Keep the earliest success and the best identified direct success separately.
     UPDATE private.gift_refunds f SET signed_success_event_id=choice.identified,
       total_success_event_id=choice.earliest
     FROM (
       SELECT CASE WHEN r.signed_success_event_id IS NULL OR
         ROW(p_object->>'charge' IS NOT NULL,private.message_told_earlier(p_tenant,p_event,r.signed_success_event_id,p_object))
         > ROW(kept.raw_payload#>>'{data,object,charge}' IS NOT NULL,false)
         THEN p_event ELSE r.signed_success_event_id END AS identified,
         CASE WHEN current_success.earliest IS NULL
           OR private.message_told_earlier(p_tenant,p_event,current_success.earliest,p_object)
         THEN p_event ELSE current_success.earliest END AS earliest
       FROM (VALUES (r.signed_success_event_id,coalesce(r.total_success_event_id,r.signed_success_event_id))) current_success(id,earliest)
       LEFT JOIN public.stripe_connect_events kept ON kept.tenant_id=p_tenant AND kept.id=current_success.id
     ) choice
     WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.account=r.account
       AND f.livemode=r.livemode AND f.refund_id=refund
       AND (f.signed_success_event_id,f.total_success_event_id) IS DISTINCT FROM (choice.identified,choice.earliest);$old$,
   $new$     UPDATE private.gift_refunds f SET signed_success_event_id=p_event
     WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.account=r.account
       AND f.livemode=r.livemode AND f.refund_id=refund;$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$   IF status='succeeded'
$old$,
   $new$   IF status='succeeded' AND r.signed_success_event_id IS NULL
$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$f.failure_tracked_from_start AND terminal.id=f.earliest_failure_event_id$old$,
   $new$terminal.id=f.last_event_id$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     IF obj->>'object' IS DISTINCT FROM 'charge'
        OR (obj?'livemode' AND obj->'livemode' IS DISTINCT FROM pg_catalog.to_jsonb(e.livemode))
        OR EXISTS (
          SELECT FROM pg_catalog.jsonb_array_elements(CASE WHEN jsonb_typeof(obj#>'{refunds,data}')='array'
            THEN obj#>'{refunds,data}' ELSE '[]'::jsonb END) AS member
           WHERE member->>'charge' IS NOT NULL AND member->>'charge' IS DISTINCT FROM obj->>'id')
     THEN review:=true;
     ELSIF jsonb_typeof(obj#>'{refunds,data}')='array'
        AND NOT private.refund_list_stands(p_tenant_id,intake,p_event_id) THEN
       wait_again:=true;
     END IF;$old$,
   $new$     IF obj->>'object' IS DISTINCT FROM 'charge' THEN review:=true; END IF;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$ IF intake IS NOT NULL AND items IS NOT NULL THEN
   PERFORM private.finish_refund_totals(p_tenant_id,p_event_id,intake);
 END IF;
 IF NOT wait_again AND NOT review AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f$old$,
   $new$ IF NOT wait_again AND NOT review AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f$new$),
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
   END IF;$old$,
   $new$     ELSE
       wait_again:=true;
     END IF;
   END IF;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$reinstated_cents bigint; reinstated_ids text[]; total text;$old$,
   $new$reinstated_cents bigint; reinstated_ids text[];$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$private.refund_review_fields(private.stopped_provider_message(p_tenant,p.id),v.fields) AS message$old$,
   $new$private.stopped_provider_message(p_tenant,p.id) AS message$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$message:=private.refund_review_fields(private.stopped_provider_message(ctx.tenant_id,p_event_id),private.parked_visible_fields());$old$,
   $new$message:=private.stopped_provider_message(ctx.tenant_id,p_event_id);$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$'amount','currency','giftAmount','giftCurrency','countedRefunds','otherRefunds','returnedBy'])||jsonb_build_object(
      'countedRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'countedRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'countedRefunds') f) END,
      'otherRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'otherRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'otherRefunds') f) END,
      'returnedBy',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'returnedBy' ELSE (stopped.message->'returnedBy')-'amount' END,$old$,
   $new$'amount','currency','giftAmount','giftCurrency'])||jsonb_build_object($new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$   'giftAmount',d.amount,'giftCurrency',d.currency,'countedRefunds',counted->'counted','otherRefunds',counted->'others','returnedBy',coalesce((
     SELECT jsonb_set(e.processing_outcome->'returned_by','{failedAt}',to_jsonb(earlier.event_created_at))
     FROM private.gift_refunds failed
     JOIN public.stripe_connect_events earlier ON earlier.tenant_id=failed.tenant_id AND earlier.id=failed.earliest_failure_event_id
     WHERE failed.tenant_id=p_tenant_id AND failed.donation_id=d.id
       AND failed.refund_id=e.processing_outcome->>'returned_refund' AND failed.state='failed'
       AND earlier.event_created_at IS NOT NULL
       AND (e.processing_outcome#>>'{returned_by,failedAt}' IS NULL
         OR earlier.event_created_at<(e.processing_outcome#>>'{returned_by,failedAt}')::timestamptz)
   ),e.processing_outcome->'returned_by'),$old$,
   $new$   'giftAmount',d.amount,'giftCurrency',d.currency,$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$'payload',e.payload_sha256)
     ||jsonb_strip_nulls(jsonb_build_object('refunds',counted->'references')))::text$old$,
   $new$'payload',e.payload_sha256))::text$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$     IF cause IS NULL THEN
       IF private.refund_total_explained(p_tenant_id,p_event_id,d.id) IS NOT NULL THEN cause:='ready';
       ELSIF jsonb_typeof(obj#>'{refunds,data}') IS DISTINCT FROM 'array' THEN
         counted:=private.refund_total_fit(p_tenant_id,p_event_id,d.id);
         IF counted IS NOT NULL THEN
           settle:='refunds_fit';
         END IF;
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
 ) AS v(target,old_text,new_text) GROUP BY v.target LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   FOREACH edit SLICE 1 IN ARRAY change.edits LOOP
     IF length(definition)-length(replace(definition,edit[1],''))<>length(edit[1]) THEN
       RAISE EXCEPTION 'Unexpected % text',change.target;
     END IF;
     definition:=replace(definition,edit[1],edit[2]);
   END LOOP;
   IF starts_with(change.target,'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
   EXECUTE definition;
   RESET ROLE;
 END LOOP;
END $patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.follow_refund_totals();
DROP FUNCTION private.refund_review_fields(jsonb,text[]);
DROP FUNCTION private.ended_refund_totals(uuid,uuid);
DROP FUNCTION private.finish_refund_totals(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_explained(uuid,uuid,uuid);
DROP FUNCTION private.keep_refund_dates(uuid,uuid,uuid,jsonb);
DROP FUNCTION private.later_refund_totals(uuid,uuid);
DROP FUNCTION private.refund_list_stands(uuid,uuid,uuid);
DROP FUNCTION private.message_told_earlier(uuid,uuid,uuid,jsonb);
DROP FUNCTION private.refund_total_fit(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_readings(uuid,uuid,uuid);
DROP FUNCTION private.refund_total_known(uuid,uuid,uuid);
ALTER TABLE private.gift_refunds DROP COLUMN earliest_failure_event_id,
  DROP COLUMN total_success_event_id,
  DROP COLUMN success_witness_ids,
  DROP COLUMN failure_tracked_from_start;

COMMIT;
