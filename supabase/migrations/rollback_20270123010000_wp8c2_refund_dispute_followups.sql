-- Run under the release maintenance window with financial writers paused.
-- Before rollback, take the dependent donor reads out of service. Resume them only
-- on a version that enforces current ownership and worker publication settings.
BEGIN;
SET LOCAL lock_timeout='5s';
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)'::regprocedure);
 old_text constant text := $old$     -- A charge is complete only when its own terminal members explain its total.
     -- Later failure can reinstate an earlier success. Failed members add no cash.
     IF jsonb_typeof(obj#>'{refunds,data}')='array'
        AND (NOT (obj->'refunds'?'has_more') OR obj#>'{refunds,has_more}'='false'::jsonb)
        AND obj->>'amount_refunded' ~ '^[0-9]{1,15}$' THEN
       SELECT wait_again OR count(*)<>count(DISTINCT member->>'id')
          OR NOT coalesce(bool_and((member->>'object'='refund'
            AND f.currency=member->>'currency' AND to_jsonb(f.amount)=member->'amount'
            AND CASE WHEN member->>'status' IN ('failed','canceled') THEN f.state='failed'
                     WHEN member->>'status'='succeeded' THEN f.state='confirmed'
                       OR (f.state='failed' AND terminal.event_created_at>e.event_created_at)
                     ELSE false END) IS TRUE),true)
          OR coalesce(sum(f.amount) FILTER (WHERE member->>'status'='succeeded'),0)<>(obj->>'amount_refunded')::bigint
         INTO wait_again
       FROM pg_catalog.jsonb_array_elements(items) member
       LEFT JOIN private.gift_refunds f ON f.tenant_id=p_tenant_id AND f.donation_id=intake AND f.account=e.provider_account_id
         AND f.livemode=e.livemode AND f.refund_id=member->>'id'
       LEFT JOIN public.stripe_connect_events terminal ON terminal.tenant_id=f.tenant_id AND terminal.id=f.last_event_id
         AND terminal.provider_account_id=f.account AND terminal.livemode=f.livemode;
     ELSE
       wait_again:=true;
     END IF;$old$;
 new_text constant text := $new$     SELECT COALESCE(sum(f.amount),0) INTO known FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id
       AND f.donation_id=intake AND f.state='confirmed';
     wait_again:=wait_again OR (obj->>'amount_refunded' ~ '^[0-9]{1,15}$' AND known>=(obj->>'amount_refunded')::bigint) IS NOT TRUE;$new$;
BEGIN
 -- The previous short statement is also the suffix of the installed block.
 IF strpos(definition,new_text)>0 AND strpos(definition,old_text)=0 THEN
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
 old_text constant text := $old$IF (partial OR private.preposted_refund_matches(p_tenant_id,intake)) AND EXISTS(SELECT 1 FROM public.staged_gifts$old$;
 new_text constant text := $new$IF partial AND EXISTS(SELECT 1 FROM public.staged_gifts$new$;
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
DO $guard$
BEGIN
 IF EXISTS(SELECT 1 FROM public.stripe_connect_events e
   WHERE e.processing_status='deferred' AND e.processing_outcome->>'outcome'='needs_review' AND e.event_type LIKE 'charge.dispute.%') THEN
   RAISE EXCEPTION 'Resolve outstanding dispute reviews before rollback';
 END IF;
END $guard$;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure);
 old_text constant text := $old$ IF decision='applied' THEN
   -- The accepted case now owns this exposure. Finish only older, verified
   -- observations of that exact dispute so they cannot strand posting.
   IF c.status IN ('open','closed','lost','won') THEN
     UPDATE public.stripe_connect_events prior SET processing_status='processed',
       processing_outcome=prior.processing_outcome||jsonb_build_object('outcome','applied','reconciled_by',p_event_id),
       processed_at=clock_timestamp(),updated_at=clock_timestamp()
     FROM private.reviewed_open_dispute_events(p_tenant_id,intake.id) reviewed
     WHERE prior.tenant_id=p_tenant_id AND prior.id=reviewed.event_id AND reviewed.dispute_id=c.dispute_id
       AND c.donation_id=intake.id AND reviewed.cents=c.amount_cents AND reviewed.observed_at<=c.observed_at
       AND (NOT reviewed.is_lost OR c.status IN ('lost','won'));
   END IF;
   UPDATE public.mission_control_tasks t SET issue_type='payment_dispute'$old$;
 new_text constant text := $new$ IF decision='applied' THEN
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
DO $patch$
DECLARE
 definition text := pg_catalog.pg_get_functiondef('private.available_dispute_cents(uuid,uuid,text,text,uuid)'::regprocedure);
 old_text constant text := $old$coalesce(sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute),0) +
     (SELECT coalesce(sum(held.cents),0) FROM (
        SELECT r.dispute_id,max(greatest(0,r.cents-coalesce(CASE WHEN booked.status='lost' THEN booked.amount_cents ELSE booked.reserved_cents END,0))) AS cents
        FROM private.reviewed_open_dispute_events(p_tenant,p_donation) r
        LEFT JOIN public.gift_disputes booked ON booked.tenant_id=d.tenant_id AND booked.donation_id=d.id
          AND booked.dispute_id=r.dispute_id AND booked.provider_account_ref=d.provider_account_ref AND booked.livemode=d.livemode
        WHERE r.dispute_id IS DISTINCT FROM p_dispute
          AND (booked.id IS NULL OR NOT (booked.amount_cents=r.cents AND
             (booked.status IN ('lost','won') OR (NOT r.is_lost AND
               (booked.status='open' OR (booked.status='closed' AND booked.observed_at>=r.observed_at))))))
        GROUP BY r.dispute_id
      ) held) AS reserved$old$;
 new_text constant text := $new$sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute) AS reserved$new$;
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
DROP FUNCTION private.reviewed_open_dispute_events(uuid,uuid);
DROP FUNCTION public.donor_portal_gift_page(uuid,uuid,uuid,text,integer);
DROP FUNCTION public.donor_fund_label(public.funds),public.donor_worker_label(public.missionaries);
DROP FUNCTION private.donor_worker_designation(uuid,uuid,text);
NOTIFY pgrst,'reload schema';
COMMIT;
