-- Reviewed open and lost disputes reserve cash on the original tenant and charge binding.
-- Way back: pause refund and dispute processing, drain review, then use the companion rollback.
-- Before rollback, take the dependent donor reads out of service. Resume them only
-- on a version that enforces current ownership and worker publication settings.
BEGIN;
SET LOCAL lock_timeout='5s';
-- A terminal review can predate this migration. Read its signed observation
-- on the original charge binding; never infer an exposure from a task label.
CREATE OR REPLACE FUNCTION private.reviewed_open_dispute_events(p_tenant uuid,p_donation uuid)
RETURNS TABLE(event_id uuid,dispute_id text,cents bigint,observed_at timestamptz,is_lost boolean)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $body$
 SELECT e.id,obj->>'id',amount.cents,e.event_created_at,obj->>'status'='lost'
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
   AND obj->>'status' IN ('needs_response','under_review','lost') AND obj->>'payment_intent'=d.stripe_payment_intent_id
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
        SELECT r.dispute_id,max(greatest(0,r.cents-coalesce(CASE WHEN booked.status='lost' THEN booked.amount_cents ELSE booked.reserved_cents END,0))) AS cents
        FROM private.reviewed_open_dispute_events(p_tenant,p_donation) r
        LEFT JOIN public.gift_disputes booked ON booked.tenant_id=d.tenant_id AND booked.donation_id=d.id
          AND booked.dispute_id=r.dispute_id AND booked.provider_account_ref=d.provider_account_ref AND booked.livemode=d.livemode
        WHERE r.dispute_id IS DISTINCT FROM p_dispute
          AND (booked.id IS NULL OR NOT (booked.amount_cents=r.cents AND
             (booked.status IN ('lost','won') OR (NOT r.is_lost AND
               (booked.status='open' OR (booked.status='closed' AND booked.observed_at>=r.observed_at))))))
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
       AND c.donation_id=intake.id AND reviewed.cents=c.amount_cents AND reviewed.observed_at<=c.observed_at
       AND (NOT reviewed.is_lost OR c.status IN ('lost','won'));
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
 old_text constant text := $old$     SELECT COALESCE(sum(f.amount),0) INTO known FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id
       AND f.donation_id=intake AND f.state='confirmed';
     wait_again:=wait_again OR (obj->>'amount_refunded' ~ '^[0-9]{1,15}$' AND known>=(obj->>'amount_refunded')::bigint) IS NOT TRUE;$old$;
 new_text constant text := $new$     -- A charge is complete only when its own terminal members explain its total.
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
     END IF;$new$;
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
CREATE OR REPLACE FUNCTION private.donor_worker_designation(p_tenant uuid,p_worker uuid,p_correction text)
RETURNS text LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $label$
  SELECT coalesce((
    SELECT coalesce(CASE WHEN p_correction IS NOT NULL THEN
             nullif(private.safe_receipt_designation(m.tenant_id,m.id,p_correction),'') END,
           nullif(private.worker_public_name_for(m.tenant_id,m.id),''))
    FROM public.missionaries m
    JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
    WHERE m.tenant_id=p_tenant AND m.id=p_worker AND NOT party.do_not_publish
  ),'Missionary support')
$label$;
REVOKE ALL ON FUNCTION private.donor_worker_designation(uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

CREATE OR REPLACE FUNCTION public.donor_worker_label(m public.missionaries)
RETURNS text LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path='' AS $label$
  SELECT coalesce((SELECT nullif(public.worker_public_name(m),'') FROM public.parties party
    WHERE (party.tenant_id,party.id)=(m.tenant_id,m.party_id) AND NOT party.do_not_publish),'Missionary support')
$label$;
CREATE OR REPLACE FUNCTION public.donor_fund_label(f public.funds)
RETURNS text LANGUAGE sql STABLE STRICT SECURITY INVOKER SET search_path='' AS $label$
  SELECT CASE WHEN f.missionary_id IS NULL THEN f.name ELSE coalesce((
    SELECT public.donor_worker_label(m) FROM public.missionaries m
    WHERE (m.tenant_id,m.id)=(f.tenant_id,f.missionary_id)),'Missionary support') END
$label$;
REVOKE ALL ON FUNCTION public.donor_fund_label(public.funds),public.donor_worker_label(public.missionaries)
  FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION public.donor_fund_label(public.funds),public.donor_worker_label(public.missionaries) TO service_role;

CREATE OR REPLACE FUNCTION public.donor_portal_gift_page(
  p_tenant_id uuid, p_donor_id uuid, p_login_id uuid, p_after text, p_limit integer
) RETURNS TABLE(gift_key text, donation jsonb, posted_lines jsonb, intakes_complete boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $fn$
  WITH viewer AS (
    SELECT l.tenant_id,p_donor_id AS donor_id
    FROM public.account_links l
    JOIN public.donors d ON d.tenant_id=l.tenant_id AND d.party_id=l.party_id
    WHERE l.tenant_id=p_tenant_id AND l.user_id=p_login_id
    GROUP BY l.tenant_id HAVING count(*)=1 AND bool_and(d.id=p_donor_id)
  ), visible AS NOT MATERIALIZED (
    SELECT d.id,d.gift_date,d.status,d.intake_format
    FROM viewer v JOIN public.donations d ON d.tenant_id=v.tenant_id
    WHERE (d.donor_id=v.donor_id OR (d.donor_id IS NULL AND (
      EXISTS (SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=v.tenant_id
        AND s.donation_id=d.id AND s.donor_id=v.donor_id)
      OR (d.id IN (SELECT public.actor_gifts_without_donor(p_tenant_id,p_login_id))
        AND NOT EXISTS (SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=v.tenant_id
          AND s.donation_id=d.id AND s.donor_id IS NOT NULL AND s.donor_id<>v.donor_id)))))
      AND NOT EXISTS (SELECT 1 FROM public.staged_gift_holds h WHERE h.tenant_id=v.tenant_id
        AND h.donation_id=d.id AND h.resolved_at IS NULL AND h.reason IN ('name_mismatch','possible_duplicate'))
      AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=v.tenant_id
        AND g.donation_id=d.id AND g.donor_id IS DISTINCT FROM v.donor_id)
  ), candidates AS MATERIALIZED (
    SELECT id,gift_date FROM visible
    WHERE intake_format='legacy_header' OR status IN ('processing','completed','failed','refunded')
    ORDER BY gift_date DESC,id LIMIT 251
  ), recent AS (
    SELECT * FROM candidates ORDER BY gift_date DESC,id LIMIT 250
  ), posted AS (
    SELECT g.id,g.donation_id FROM viewer v
    JOIN public.posted_gifts g ON g.tenant_id=v.tenant_id AND g.donor_id=v.donor_id
    WHERE g.donation_id IS NULL OR EXISTS (SELECT 1 FROM visible d WHERE d.id=g.donation_id)
  ), gift_keys AS (
    SELECT CASE WHEN coalesce(r.id,g.donation_id) IS NULL THEN 'p:'||g.id
                ELSE 'i:'||coalesce(r.id,g.donation_id) END AS key,
           r.id AS header_id,g.id AS posted_id,coalesce(r.id,g.donation_id) AS intake_id
    FROM recent r FULL JOIN posted g ON g.donation_id=r.id
  ), page AS MATERIALIZED (
    SELECT * FROM gift_keys WHERE key COLLATE "C" > p_after COLLATE "C"
    ORDER BY key COLLATE "C" LIMIT greatest(0,least(p_limit,100))
  ), balances AS MATERIALIZED (
    SELECT p.posted_id,st.is_void,
      CASE WHEN st.is_void THEN 0 ELSE private.refund_fee_balance(g.tenant_id,g.id) END AS fee_cover_amount_cents,
      coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
        WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.loss_posted AND c.status='lost'),0)::bigint AS reversed_amount_cents
    FROM page p JOIN public.posted_gifts g ON g.tenant_id=p_tenant_id AND g.id=p.posted_id
    CROSS JOIN LATERAL (SELECT s.is_void FROM private.posted_gift_revision_state s
      WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id LIMIT 1) st
  ), effective_lines AS MATERIALIZED (
    SELECT current_line.* FROM balances bal
    CROSS JOIN LATERAL (SELECT l.* FROM private.posted_gift_current_lines l
      WHERE l.tenant_id=p_tenant_id AND l.posted_gift_id=bal.posted_id OFFSET 0) current_line
  ), posted_labels AS MATERIALIZED (
    SELECT l.tenant_id,l.posted_gift_id,l.id,l.line_number,l.fund_id,l.missionary_id,l.is_fee_cover,l.amount,
      CASE WHEN coalesce(l.missionary_id,f.missionary_id) IS NULL THEN coalesce(l.designation,f.name)
           ELSE private.donor_worker_designation(l.tenant_id,coalesce(l.missionary_id,f.missionary_id),l.designation) END AS label
    FROM balances bal CROSS JOIN LATERAL (SELECT t.* FROM private.posted_gift_line_targets t
      WHERE t.tenant_id=p_tenant_id AND t.posted_gift_id=bal.posted_id OFFSET 0) l
    LEFT JOIN public.funds f ON (f.tenant_id,f.id)=(l.tenant_id,l.fund_id)
  ), detail_lines AS (
    SELECT l.donation_id,l.line_number,l.fund_id,safe.label AS fund_name,l.missionary_id,
      CASE WHEN l.missionary_id IS NOT NULL THEN safe.label END AS worker_public_name,l.is_fee_cover,l.amount
    FROM public.line_based_gift_lines(p_tenant_id,ARRAY(
      SELECT p.header_id FROM page p JOIN public.donations d ON d.tenant_id=p_tenant_id
      AND d.id=p.header_id WHERE p.posted_id IS NULL AND d.intake_format='line_based')) l
    LEFT JOIN public.funds f ON f.tenant_id=p_tenant_id AND f.id=l.fund_id
    CROSS JOIN LATERAL (SELECT CASE WHEN l.missionary_id IS NOT NULL THEN private.donor_worker_designation(p_tenant_id,l.missionary_id,NULL)
      ELSE public.donor_fund_label(f) END AS label) safe
    UNION ALL
    SELECT p.header_id,l.line_number,l.fund_id,l.label,l.missionary_id,
      CASE WHEN l.missionary_id IS NOT NULL THEN l.label END,l.is_fee_cover,
      CASE WHEN bal.is_void THEN 0::bigint WHEN l.is_fee_cover THEN greatest(0,l.amount+coalesce((
        SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
        WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0))::bigint
        ELSE eff.effective_amount_cents END
    FROM posted_labels l JOIN page p ON p.posted_id=l.posted_gift_id
    JOIN public.donations d ON d.tenant_id=p_tenant_id AND d.id=p.header_id AND d.intake_format='line_based'
    JOIN balances bal ON bal.posted_id=l.posted_gift_id
    LEFT JOIN effective_lines eff ON eff.posted_gift_line_id=l.id
  ), details AS (
    SELECT l.donation_id,jsonb_agg(to_jsonb(l) ORDER BY l.line_number) AS lines
    FROM detail_lines l GROUP BY l.donation_id
  ), financial AS (
    SELECT g.id AS posted_gift_id,jsonb_agg(jsonb_build_object(
      'posted_gift_id',g.id,'tenant_id',g.tenant_id,'donation_id',g.donation_id,'donor_id',g.donor_id,
      'legal_entity_id',l.legal_entity_id,'gift_date',l.gift_date,'posted_at',g.posted_at,'currency',l.currency,
      'recorded_outside_asym',l.recorded_outside_asym,'is_anonymous',l.is_anonymous,
      'effective_amount_cents',l.effective_amount_cents,'fee_cover_amount_cents',bal.fee_cover_amount_cents,
      'reversed_amount_cents',bal.reversed_amount_cents,'refundedAmountCents',coalesce(d.refund_amount,0),
      'fund_id',l.fund_id,'fund_name',pl.label,'missionary_id',l.missionary_id,
      'worker_public_name',CASE WHEN l.missionary_id IS NOT NULL THEN pl.label END)
      ORDER BY l.line_number) AS lines
    FROM effective_lines l JOIN public.posted_gifts g ON g.tenant_id=l.tenant_id AND g.id=l.posted_gift_id
    JOIN balances bal ON bal.posted_id=g.id
    JOIN posted_labels pl ON (pl.tenant_id,pl.id)=(l.tenant_id,l.posted_gift_line_id)
    LEFT JOIN public.donations d ON (d.tenant_id,d.id)=(g.tenant_id,g.donation_id)
    GROUP BY g.id
  )
  SELECT p.key,CASE WHEN d.id IS NOT NULL THEN jsonb_build_object(
    'id',d.id,'amount',d.amount,'refund_amount',d.refund_amount,'currency',d.currency,'status',d.status,
    'donation_type',d.donation_type,'payment_method',d.payment_method,'is_recurring',d.is_recurring,
    'recurring_interval',d.recurring_interval,'gift_date',d.gift_date,'created_at',d.created_at,
    'completed_at',d.completed_at,'processed_at',d.processed_at,'intake_format',d.intake_format,
    'stripe_payment_intent_id',d.stripe_payment_intent_id,'stripe_charge_id',d.stripe_charge_id,
    'fund',CASE WHEN f.id IS NOT NULL THEN jsonb_build_object('id',f.id,'name',CASE WHEN d.missionary_id IS NOT NULL THEN private.donor_worker_designation(d.tenant_id,d.missionary_id,NULL) ELSE public.donor_fund_label(f) END) END,
    'missionary',CASE WHEN m.id IS NOT NULL THEN jsonb_build_object('id',m.id,'worker_public_name',public.donor_worker_label(m),
      'worker_public_profile',public.worker_public_profile(m)) END,
    'lines',coalesce(dt.lines,'[]'),'staged_gift',CASE WHEN s.id IS NOT NULL THEN jsonb_build_object('status',s.status) END)
    END,coalesce(fin.lines,'[]'),(SELECT count(*)<=250 FROM candidates)
  FROM page p
  LEFT JOIN public.donations d ON d.tenant_id=p_tenant_id AND d.id=p.header_id
  LEFT JOIN public.funds f ON f.tenant_id=d.tenant_id AND f.id=d.fund_id
  LEFT JOIN public.missionaries m ON m.tenant_id=d.tenant_id AND m.id=d.missionary_id
  LEFT JOIN public.staged_gifts s ON s.tenant_id=d.tenant_id AND s.donation_id=d.id
  LEFT JOIN details dt ON dt.donation_id=d.id
  LEFT JOIN financial fin ON fin.posted_gift_id=p.posted_id
  ORDER BY p.key COLLATE "C"
$fn$;
ALTER FUNCTION public.donor_portal_gift_page(uuid,uuid,uuid,text,integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.donor_portal_gift_page(uuid,uuid,uuid,text,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.donor_portal_gift_page(uuid,uuid,uuid,text,integer) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
