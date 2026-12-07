-- Reviewed open disputes reserve cash on the original tenant and charge binding.
-- Way back: pause refund and dispute processing, drain review, then use the companion rollback.
BEGIN;
SET LOCAL lock_timeout='5s';
-- A terminal review can predate this migration. Read its signed observation
-- on the original charge binding; never infer an exposure from a task label.
CREATE OR REPLACE FUNCTION private.reviewed_open_dispute_events(p_tenant uuid,p_donation uuid)
RETURNS TABLE(event_id uuid,dispute_id text,cents bigint,observed_at timestamptz)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $body$
 SELECT e.id,obj->>'id',amount.cents,e.event_created_at
 FROM public.donations d JOIN public.stripe_connect_events e ON e.tenant_id=d.tenant_id
   AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
 CROSS JOIN LATERAL (SELECT e.raw_payload#>'{data,object}' AS obj) payload
 CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(obj->'amount')='number'
   AND obj->>'amount' ~ '^[1-9][0-9]{0,14}$' THEN (obj->>'amount')::bigint END AS cents) amount
 WHERE d.tenant_id=p_tenant AND d.id=p_donation AND e.processing_status='deferred'
   AND e.processing_outcome->>'outcome'='needs_review' AND e.event_type LIKE 'charge.dispute.%'
   AND e.raw_payload->>'id'=e.stripe_event_id AND e.raw_payload->>'type'=e.event_type
   AND e.raw_payload->>'account'=e.provider_account_id AND e.raw_payload->'livemode'=to_jsonb(e.livemode)
   AND obj->>'object'='dispute' AND obj->>'id' ~ '^(dp|du)_[A-Za-z0-9]+$'
   AND obj->>'status' IN ('needs_response','under_review') AND obj->>'payment_intent'=d.stripe_payment_intent_id
   AND obj->>'currency'=d.currency AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(e.livemode))
   AND amount.cents<=d.amount
$body$;
REVOKE ALL ON FUNCTION private.reviewed_open_dispute_events(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.reviewed_open_dispute_events(uuid,uuid) TO tenant_guard;
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('private.available_dispute_cents(uuid,uuid,text,text,uuid)'::regprocedure);
 old_text constant text := $old$sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute) AS reserved$old$;
 new_text constant text := $new$coalesce(sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute),0) +
     (SELECT coalesce(sum(held.cents),0) FROM (
        SELECT r.dispute_id,max(greatest(0,r.cents-coalesce(booked.reserved_cents,0))) AS cents
        FROM private.reviewed_open_dispute_events(p_tenant,p_donation) r
        LEFT JOIN public.gift_disputes booked ON booked.tenant_id=d.tenant_id AND booked.donation_id=d.id
          AND booked.dispute_id=r.dispute_id AND booked.provider_account_ref=d.provider_account_ref AND booked.livemode=d.livemode
        WHERE r.dispute_id IS DISTINCT FROM p_dispute
          AND (booked.id IS NULL OR NOT (booked.amount_cents=r.cents AND
             (booked.status IN ('open','lost','won') OR (booked.status='closed' AND booked.observed_at>=r.observed_at))))
        GROUP BY r.dispute_id
      ) held) AS reserved$new$;
BEGIN
 IF strpos(definition,new_text)>0 THEN
   IF strpos(substr(definition,strpos(definition,new_text)+length(new_text)),new_text)>0 OR strpos(replace(definition,new_text,''),old_text)>0 THEN
     RAISE EXCEPTION 'Repeated installed definition in private.available_dispute_cents(uuid,uuid,text,text,uuid)';
   END IF;
   RETURN;
 END IF;
 IF strpos(definition,old_text)=0 OR strpos(substr(definition,strpos(definition,old_text)+length(old_text)),old_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of private.available_dispute_cents(uuid,uuid,text,text,uuid)';
 END IF;
 EXECUTE replace(definition,old_text,new_text);
END $patch$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure);
 old_text constant text := $old$ IF decision='applied' THEN
   UPDATE public.mission_control_tasks t SET issue_type='payment_dispute'$old$;
 new_text constant text := $new$ IF decision='applied' THEN
   -- The accepted case now owns this exposure. Finish only older, verified
   -- observations of that exact dispute so they cannot strand posting.
   IF c.status IN ('open','closed','lost','won') THEN
     UPDATE public.stripe_connect_events prior SET processing_status='processed',
       processing_outcome=prior.processing_outcome||jsonb_build_object('outcome','applied','reconciled_by',p_event_id),
       processed_at=clock_timestamp(),updated_at=clock_timestamp()
     FROM private.reviewed_open_dispute_events(p_tenant_id,intake.id) reviewed
     WHERE prior.tenant_id=p_tenant_id AND prior.id=reviewed.event_id AND reviewed.dispute_id=c.dispute_id
       AND c.donation_id=intake.id AND reviewed.cents=c.amount_cents AND reviewed.observed_at<=c.observed_at;
   END IF;
   UPDATE public.mission_control_tasks t SET issue_type='payment_dispute'$new$;
BEGIN
 IF strpos(definition,new_text)>0 THEN
   IF strpos(substr(definition,strpos(definition,new_text)+length(new_text)),new_text)>0 OR strpos(replace(definition,new_text,''),old_text)>0 THEN
     RAISE EXCEPTION 'Repeated installed definition in tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)';
   END IF;
   RETURN;
 END IF;
 IF strpos(definition,old_text)=0 OR strpos(substr(definition,strpos(definition,old_text)+length(old_text)),old_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)';
 END IF;
 EXECUTE replace(definition,old_text,new_text);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)'::regprocedure);
 old_text constant text := $old$IF partial AND EXISTS(SELECT 1 FROM public.staged_gifts$old$;
 new_text constant text := $new$IF (partial OR private.preposted_refund_matches(p_tenant_id,intake)) AND EXISTS(SELECT 1 FROM public.staged_gifts$new$;
BEGIN
 IF strpos(definition,new_text)>0 THEN
   IF strpos(substr(definition,strpos(definition,new_text)+length(new_text)),new_text)>0 OR strpos(replace(definition,new_text,''),old_text)>0 THEN
     RAISE EXCEPTION 'Repeated installed definition in tenant_guard.reduce_deferred_refund(uuid,uuid,integer)';
   END IF;
   RETURN;
 END IF;
 IF strpos(definition,old_text)=0 OR strpos(substr(definition,strpos(definition,old_text)+length(old_text)),old_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.reduce_deferred_refund(uuid,uuid,integer)';
 END IF;
 EXECUTE replace(definition,old_text,new_text);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)'::regprocedure);
 old_text constant text := $old$     wait_again:=wait_again OR (obj->>'amount_refunded' ~ '^[0-9]{1,15}$' AND known>=(obj->>'amount_refunded')::bigint) IS NOT TRUE;$old$;
 new_text constant text := $new$     -- Count historical refunds only when this complete snapshot names each
     -- ID once and its later signed failure explains why today's total is lower.
     IF obj->>'amount_refunded' ~ '^[0-9]{1,15}$' AND known<(obj->>'amount_refunded')::bigint
        AND (NOT (obj->'refunds'?'has_more') OR obj#>'{refunds,has_more}'='false'::jsonb) THEN
       SELECT CASE WHEN count(*)=count(DISTINCT member->>'id')
          AND bool_and((member->>'status'='succeeded' AND member->>'object'='refund'
            AND f.currency=member->>'currency' AND to_jsonb(f.amount)=member->'amount'
            AND (f.state='confirmed' OR (f.state='failed' AND terminal.event_created_at>e.event_created_at))) IS TRUE)
          AND sum(f.amount)=(obj->>'amount_refunded')::bigint
         THEN (obj->>'amount_refunded')::bigint ELSE known END INTO known
       FROM jsonb_array_elements(items) member
       LEFT JOIN private.gift_refunds f ON f.tenant_id=p_tenant_id AND f.donation_id=intake AND f.account=e.provider_account_id
         AND f.livemode=e.livemode AND f.refund_id=member->>'id'
       LEFT JOIN public.stripe_connect_events terminal ON terminal.tenant_id=f.tenant_id AND terminal.id=f.last_event_id
         AND terminal.provider_account_id=f.account AND terminal.livemode=f.livemode;
     END IF;
     wait_again:=wait_again OR (obj->>'amount_refunded' ~ '^[0-9]{1,15}$' AND known>=(obj->>'amount_refunded')::bigint) IS NOT TRUE;$new$;
BEGIN
 IF strpos(definition,new_text)>0 THEN
   IF strpos(substr(definition,strpos(definition,new_text)+length(new_text)),new_text)>0 OR strpos(replace(definition,new_text,''),old_text)>0 THEN
     RAISE EXCEPTION 'Repeated installed definition in tenant_guard.reduce_deferred_refund(uuid,uuid,integer)';
   END IF;
   RETURN;
 END IF;
 IF strpos(definition,old_text)=0 OR strpos(substr(definition,strpos(definition,old_text)+length(old_text)),old_text)>0 THEN
   RAISE EXCEPTION 'Unexpected definition of tenant_guard.reduce_deferred_refund(uuid,uuid,integer)';
 END IF;
 EXECUTE replace(definition,old_text,new_text);
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst,'reload schema';
COMMIT;
