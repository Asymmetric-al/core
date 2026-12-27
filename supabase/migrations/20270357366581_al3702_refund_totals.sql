-- EXPAND-EXCEPTION: The revoke removes only the temporary schema CREATE grant made in this transaction to replace a function as its owner. Runtime privileges are unchanged.
-- AL-3702. A refund total without a list of refunds ends by itself.
--
-- The payment provider sends "charge.refunded" with the total paid back, but no longer with
-- the refunds that make it up. Giving could end such a total only by that list, so every
-- ordinary refund left a stopped message for a person.
--
-- private.refund_total_known lists the refunds Core holds for the payment of a total. It is
-- the only place that does, for Giving and for a person alike:
--   explained  The refunds a message had called paid by the second of the total, and that
--              hadn't failed by then, add up to it. Giving ends a total by this alone, or
--              when a later total of the same charge that is explained isn't lower
--              (private.refund_total_explained).
--   held       Also a refund that was only on its way by then and is paid now. A person may
--              settle such a total as already recorded.
--   fits       Some of the refunds known by then add up to it, whatever became of them
--              (private.refund_total_fit). The provider doesn't say whether a total falls
--              when a refund fails, or counts one on its way. A person settles by this only
--              after a look at the provider, and never for a total with a list. Giving never does.
--
-- private.follow_refund_totals runs whenever Core records something about a refund. It ends
-- the waiting and stopped totals of the gift that are explained now. When a refund failed, it
-- also puts an ended total back on the list that needed the failed refund.
--
-- Nothing here records a refund, moves money or calls the payment provider. The new column
-- starts empty and no row is rewritten: a total that stopped before this file ends with the
-- next refund message of its gift, or when a person tries it again.
--
-- Recovery. This file runs in one transaction. A second run fails at ADD COLUMN, because
-- the column exists, and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.refund_total_readings(uuid,uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366581.
--
-- Grants: docs/security/function-execute-grants/al-3702-refund-totals.md.
-- Down: rollback_20270357366581_al3702_refund_totals.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- A provider can tell a failure twice, and the later message can arrive first. last_event_id
-- keeps the first to arrive. NULL on a failed refund from before this file: that one counts.
ALTER TABLE private.gift_refunds ADD COLUMN earliest_failure_event_id uuid;
COMMENT ON COLUMN private.gift_refunds.earliest_failure_event_id IS
  'The earliest message that called this refund failed or canceled, whatever came first (AL-3702).';

CREATE FUNCTION private.refund_total_known(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid)
RETURNS TABLE (refund_id text, amount bigint, currency text, state text, made_at timestamptz, made boolean, paid boolean, stood boolean, same_charge boolean)
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT f.refund_id,f.amount,f.currency,f.state,told.made_at,coalesce(told.made_at<=t.event_created_at,false),told.paid,
   f.state='confirmed' OR coalesce(f.state='failed' AND (SELECT failure.event_created_at FROM public.stripe_connect_events failure
     -- CASE, not coalesce(): under row security an index can't serve a comparison with coalesce().
     WHERE failure.tenant_id=f.tenant_id AND failure.id=CASE WHEN f.earliest_failure_event_id IS NULL THEN f.last_event_id
       ELSE f.earliest_failure_event_id END)>t.event_created_at,false),told.same_charge
 FROM public.stripe_connect_events t
 JOIN private.gift_refunds f ON f.tenant_id=t.tenant_id AND f.donation_id=p_donation_id AND f.account=t.provider_account_id AND f.livemode=t.livemode
 CROSS JOIN LATERAL (
   -- The messages of one refund can fall on either side of a second. A refund made by then
   -- also counts when the message that calls it paid is one second later than the total.
   -- Known limit: a failure whose message is stamped one second late still leaves its refund
   -- standing at the total. That matters only when a second refund of the payment, which Core
   -- doesn't know, falls in the second in which the first one fails.
   SELECT coalesce(bool_or(m.item->>'status'='succeeded' AND (l.event_created_at<=t.event_created_at
       OR (l.event_created_at<=t.event_created_at+interval '1 second' AND m.created_at<=t.event_created_at))),false) AS paid,
     least(min(l.event_created_at),min(m.created_at)) AS made_at,
     bool_and(m.charge=t.raw_payload#>>'{data,object,id}') AS same_charge
   FROM public.stripe_connect_events l
   CROSS JOIN LATERAL (
     SELECT v AS item,coalesce(v->>'charge',CASE WHEN l.event_type='charge.refunded' THEN l.raw_payload#>>'{data,object,id}' END) AS charge,
       CASE WHEN jsonb_typeof(v->'created')='number' AND v->>'created' ~ '^[0-9]{1,12}$' THEN to_timestamp((v->>'created')::bigint) END AS created_at
     FROM jsonb_array_elements(CASE WHEN l.event_type<>'charge.refunded' THEN jsonb_build_array(l.raw_payload#>'{data,object}')
       WHEN jsonb_typeof(l.raw_payload#>'{data,object,refunds,data}')='array' THEN l.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) v) m
   WHERE l.tenant_id=f.tenant_id AND m.item->>'id'=f.refund_id
     AND l.id=ANY(ARRAY(SELECT u.id FROM unnest(ARRAY[f.first_event_id,f.last_event_id,f.signed_success_event_id,f.earliest_failure_event_id]) u(id)
       UNION SELECT o.event_id FROM public.payment_observations o
        WHERE o.tenant_id=f.tenant_id AND o.donation_id=f.donation_id AND o.effect_kind='refund_confirmed'))) told
 WHERE t.tenant_id=p_tenant_id AND t.id=p_event_id AND t.event_type='charge.refunded'
$$;

CREATE FUNCTION private.refund_total_readings(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid)
RETURNS TABLE (explained boolean, held boolean)
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT coalesce(bool_and(k.currency=t.currency),true) AND coalesce(sum(k.amount) FILTER (WHERE k.paid AND k.stood AND k.same_charge),0)=t.cents,
   coalesce(bool_and(k.currency=t.currency)
     AND sum(k.amount) FILTER (WHERE k.stood AND CASE k.state WHEN 'confirmed' THEN k.made ELSE k.paid END)=t.cents,false)
 FROM (SELECT (e.raw_payload#>>'{data,object,amount_refunded}')::bigint AS cents,e.raw_payload#>>'{data,object,currency}' AS currency
   FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.event_type='charge.refunded'
     AND e.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$') t
 LEFT JOIN LATERAL private.refund_total_known(p_tenant_id,p_event_id,p_donation_id) k ON k.same_charge IS NOT FALSE -- A refund of another charge says nothing about this one.
 GROUP BY t.cents,t.currency
$$;

-- The refunds known by the second of a total that add up to it: the set that leaves the
-- fewest out, and of those the earlier refunds. NULL: no set does, or there are more than 12.
-- It also names every other refund of the payment that Core knows, so that a person can
-- compare all of them with the provider.
CREATE FUNCTION private.refund_total_fit(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid)
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
 WITH known AS MATERIALIZED (
   SELECT k.refund_id,k.amount,k.currency,k.state,k.made_at,k.made AND k.same_charge IS NOT FALSE AS tried
   FROM private.refund_total_known(p_tenant_id,p_event_id,p_donation_id) k
 ), tried AS MATERIALIZED (
   SELECT k.refund_id,k.amount,k.currency,(row_number() OVER (ORDER BY k.made_at,k.refund_id))::integer-1 AS place,count(*) OVER () AS refunds
   FROM known k WHERE k.tried
 ), chosen AS (
   SELECT array_agg(k.refund_id) AS refunds FROM generate_series(1,(SELECT (1<<count(*)::integer)-1 FROM tried WHERE refunds<=12)) s(members)
   JOIN tried k ON (s.members>>k.place)&1=1
   JOIN public.stripe_connect_events e ON e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$'
   GROUP BY s.members,e.raw_payload
   HAVING sum(k.amount)=(e.raw_payload#>>'{data,object,amount_refunded}')::bigint AND bool_and(k.currency=e.raw_payload#>>'{data,object,currency}')
   ORDER BY count(*) DESC,array_agg(k.place ORDER BY k.place) LIMIT 1
 )
 SELECT jsonb_build_object('counted',jsonb_agg(one.refund ORDER BY k.made_at,k.refund_id) FILTER (WHERE k.refund_id=ANY(c.refunds)),
   'others',jsonb_agg(one.refund ORDER BY k.made_at,k.refund_id) FILTER (WHERE k.refund_id<>ALL(c.refunds)))
 FROM chosen c CROSS JOIN known k CROSS JOIN LATERAL (SELECT jsonb_build_object('amount',k.amount,'on',k.made_at,'state',k.state) AS refund) one
 HAVING count(*)>0
$$;

-- Of several messages that call a refund paid, or failed, the earliest is kept.
CREATE FUNCTION private.message_told_earlier(p_tenant_id uuid, p_event_id uuid, p_kept_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT EXISTS (SELECT 1 FROM public.stripe_connect_events e JOIN public.stripe_connect_events kept ON kept.tenant_id=e.tenant_id AND kept.id=p_kept_id
   WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.event_created_at<kept.event_created_at)
$$;

-- Keeps a message that called a refund failed or canceled, when it is earlier than the one
-- kept. For Giving, which reads the message, and for a person who settles it unread. The
-- trigger on the refund then looks back at the totals.
CREATE FUNCTION private.keep_earliest_failure(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid, p_object jsonb)
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
 UPDATE private.gift_refunds f SET earliest_failure_event_id=p_event_id FROM public.stripe_connect_events e
  WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND p_object->>'status' IN ('failed','canceled')
    AND f.tenant_id=e.tenant_id AND f.donation_id=p_donation_id AND f.account=e.provider_account_id AND f.livemode=e.livemode
    AND f.refund_id=p_object->>'id' AND f.state='failed'
    AND (coalesce(f.earliest_failure_event_id,f.last_event_id) IS NULL
      OR private.message_told_earlier(p_tenant_id,p_event_id,coalesce(f.earliest_failure_event_id,f.last_event_id)))
$$;

-- The open and ended totals of the same charge from the same second or later that aren't
-- lower. All totals of a charge carry its ID, so stripe_connect_events_reversal_messages_idx
-- finds them. It runs as its owner because row security keeps the comparison of that ID out
-- of the index, and then every message of the organization would be read.
CREATE FUNCTION private.later_refund_totals(p_tenant_id uuid, p_event_id uuid)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
 IF p_tenant_id IS NULL OR p_tenant_id::text IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id',true) THEN
   RAISE EXCEPTION 'later_refund_totals: another organization is entered' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT o.id FROM public.stripe_connect_events t JOIN public.stripe_connect_events o ON o.tenant_id=t.tenant_id
     AND o.provider_account_id=t.provider_account_id AND o.livemode=t.livemode AND o.id<>t.id
     AND o.raw_payload#>>'{data,object,id}'=t.raw_payload#>>'{data,object,id}'
     -- The LIKE is the condition of the index.
     AND o.event_type LIKE 'charge.refund%' AND o.event_type=t.event_type
   WHERE t.tenant_id=p_tenant_id AND t.id=p_event_id AND t.event_type='charge.refunded'
     AND o.processing_status IN ('deferred','processed') AND o.event_created_at>=t.event_created_at
     AND o.raw_payload#>>'{data,object,payment_intent}'=t.raw_payload#>>'{data,object,payment_intent}'
     AND o.raw_payload#>>'{data,object,object}'='charge' AND o.raw_payload#>>'{data,object,currency}'=t.raw_payload#>>'{data,object,currency}'
     AND o.raw_payload->>'account'=o.provider_account_id AND o.raw_payload->'livemode'=to_jsonb(o.livemode)
     AND CASE WHEN o.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$' AND t.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$'
       THEN (o.raw_payload#>>'{data,object,amount_refunded}')::bigint>=(t.raw_payload#>>'{data,object,amount_refunded}')::bigint ELSE false END;
END $$;

-- Whether Giving may end a total without a list, and by which rule. NULL: it waits.
CREATE FUNCTION private.refund_total_explained(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid)
RETURNS text
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE t record;
BEGIN
 SELECT e.provider_account_id,e.livemode,e.event_created_at,e.raw_payload#>'{data,object}' AS obj INTO t
   FROM public.stripe_connect_events e JOIN public.donations d ON d.tenant_id=e.tenant_id AND d.id=p_donation_id
    AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode
    AND d.stripe_payment_intent_id=e.raw_payload#>>'{data,object,payment_intent}'
  WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.event_type='charge.refunded'
    AND e.raw_payload->>'type'=e.event_type AND e.raw_payload->>'account'=e.provider_account_id AND e.raw_payload->'livemode'=to_jsonb(e.livemode)
    AND e.raw_payload#>>'{data,object,object}'='charge' AND e.raw_payload#>>'{data,object,id}' ~ '^ch_[A-Za-z0-9]+$'
    AND e.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$'
    AND e.raw_payload#>>'{data,object,currency}'=d.currency
    AND jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}') IS DISTINCT FROM 'array';
 IF NOT FOUND THEN RETURN NULL; END IF;
 IF (SELECT r.explained FROM private.refund_total_readings(p_tenant_id,p_event_id,p_donation_id) r) THEN RETURN 'explained'; END IF;
 -- What was paid back up to a later total is known, so this one can't mean unknown money.
 IF EXISTS (SELECT 1 FROM private.later_refund_totals(p_tenant_id,p_event_id) o(id)
    CROSS JOIN LATERAL private.refund_total_readings(p_tenant_id,o.id,p_donation_id) r WHERE r.explained) THEN RETURN 'covered'; END IF;
 RETURN NULL;
END $$;

-- Ends the open totals of a gift that its refunds explain by now. The caller holds the gift.
-- A total somebody else holds is left out. Giving's own work on it waits for the gift and then
-- sees the same. A person's decision on it is refused, and the total ends with the next refund
-- message or a new try. A total that came before its payment and doesn't know the gift yet is
-- left to its own next try, which ends it by the same rule and first closes the task and the
-- case of the unknown payment.
CREATE FUNCTION private.finish_refund_totals(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid)
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE open_total record; reading text;
BEGIN
 FOR open_total IN SELECT e.id FROM public.donations d JOIN public.stripe_connect_events e ON e.tenant_id=d.tenant_id
     AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
     AND ((e.raw_payload->'data')->'object')->>'payment_intent'=d.stripe_payment_intent_id
     WHERE d.tenant_id=p_tenant_id AND d.id=p_donation_id AND e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
       AND e.event_type LIKE 'charge.refund%' AND e.event_type='charge.refunded' AND e.id IS DISTINCT FROM p_event_id
       AND e.processing_outcome->>'donation_id' IS NOT NULL
     ORDER BY e.id FOR NO KEY UPDATE OF e SKIP LOCKED LOOP
   reading:=private.refund_total_explained(p_tenant_id,open_total.id,p_donation_id);
   CONTINUE WHEN reading IS NULL;
   UPDATE public.stripe_connect_events v SET processing_status='processed',processed_at=clock_timestamp(),updated_at=clock_timestamp(),
     processing_outcome=(v.processing_outcome-'returned_by')||jsonb_build_object('outcome','total_explained','total',reading,'awaiting_stage',false,'reconciled_by',p_event_id)
    WHERE v.tenant_id=p_tenant_id AND v.id=open_total.id;
   UPDATE public.mission_control_tasks t SET updated_at=clock_timestamp(),
     description='The refunds Core holds explain the total of the payment provider. Review the gift balance and posting status.'
    WHERE t.tenant_id=p_tenant_id AND t.status IN ('open','in_progress') AND t.issue_type IN ('payment_event_deferred','payment_refund_review')
      AND EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=t.tenant_id AND l.task_id=t.id
        AND l.record_type='stripe_connect_event' AND l.record_id=open_total.id::text);
 END LOOP;
END $$;

CREATE FUNCTION private.follow_refund_totals()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE ended record; failure_at timestamptz;
BEGIN
 PERFORM private.finish_refund_totals(NEW.tenant_id,NEW.last_event_id,NEW.donation_id);
 IF NEW.state<>'failed' OR (TG_OP='UPDATE' AND OLD.state='failed'
     AND NEW.earliest_failure_event_id IS NOT DISTINCT FROM OLD.earliest_failure_event_id) THEN RETURN NULL; END IF;
 -- A failure looks back at totals told in its own second or later: once, and once more when
 -- an earlier message about it arrives.
 SELECT l.event_created_at INTO failure_at FROM public.stripe_connect_events l WHERE l.tenant_id=NEW.tenant_id AND l.id=coalesce(NEW.earliest_failure_event_id,NEW.last_event_id);
 FOR ended IN SELECT e.id,e.processing_status FROM public.donations d JOIN public.stripe_connect_events e ON e.tenant_id=d.tenant_id
     AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
     AND e.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
     WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id AND e.event_created_at>=coalesce(failure_at,'-infinity')
       AND e.event_type='charge.refunded' AND e.id IS DISTINCT FROM NEW.last_event_id
       AND ((e.processing_status='processed' AND e.processing_outcome->>'outcome'='total_explained')
         OR (e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'
           -- One whose own full list explained it doesn't need the refunds Core holds.
           AND NOT coalesce(jsonb_array_length(CASE WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array'
             THEN e.raw_payload#>'{data,object,refunds,data}' END)>0 AND e.raw_payload#>'{data,object,refunds,has_more}' IS DISTINCT FROM 'true'::jsonb,false)))
     ORDER BY e.id FOR NO KEY UPDATE OF e LOOP
   CONTINUE WHEN private.refund_total_explained(NEW.tenant_id,ended.id,NEW.donation_id) IS NOT NULL;
   CONTINUE WHEN ended.processing_status='ignored'
     AND (SELECT r.held FROM private.refund_total_readings(NEW.tenant_id,ended.id,NEW.donation_id) r);
   -- A new attempt number, so that a person can decide again and the first decision stays. It
   -- is the last one, so that a new try that finds nothing puts the total back on the list.
   UPDATE public.stripe_connect_events v SET processing_status='deferred',processed_at=NULL,updated_at=clock_timestamp(),
     process_attempts=v.process_attempts+1,max_attempts=v.process_attempts+1,
     processing_outcome=(v.processing_outcome-ARRAY['settled_as','settled_generation','total','reconciled_by','refund_attempt'])
       ||jsonb_build_object('donation_id',NEW.donation_id,'returned_by',jsonb_build_object('amount',NEW.amount,'failedAt',failure_at))
    WHERE v.tenant_id=NEW.tenant_id AND v.id=ended.id;
   PERFORM private.stop_deferred_event(NEW.tenant_id,ended.id,false);
   UPDATE public.mission_control_tasks t SET description='A refund failed or was canceled. The refunds Core holds that were paid back by the time of a total of the payment provider don''t add up to it.'
    WHERE t.tenant_id=NEW.tenant_id AND t.id=(SELECT (v.processing_outcome->>'task_id')::uuid FROM public.stripe_connect_events v
      WHERE v.tenant_id=NEW.tenant_id AND v.id=ended.id);
 END LOOP;
 RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION private.refund_total_readings(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_known(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_fit(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.later_refund_totals(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.message_told_earlier(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.keep_earliest_failure(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_explained(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.finish_refund_totals(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.follow_refund_totals() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_total_readings(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_total_known(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.later_refund_totals(uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.message_told_earlier(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.keep_earliest_failure(uuid,uuid,uuid,jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_total_explained(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.finish_refund_totals(uuid,uuid,uuid) TO tenant_guard;

CREATE TRIGGER follow_refund_totals AFTER INSERT OR UPDATE OF state,last_event_id,signed_success_event_id,earliest_failure_event_id ON private.gift_refunds
 FOR EACH ROW EXECUTE FUNCTION private.follow_refund_totals();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE change record; definition text; first integer; last integer;
BEGIN
 -- The sum over the refunds Core holds moves out of the answer to a person, so that the
 -- two rules share it.
 definition:=pg_catalog.pg_get_functiondef('private.stopped_provider_message(uuid,uuid)'::regprocedure);
 first:=strpos(definition,'(SELECT sum(f.amount)=v_amount AND min(f.currency)=v_currency');
 last:=strpos(definition,E') IS TRUE THEN\n       cause:=''already_recorded'';');
 IF first=0 OR last<first OR pg_catalog.md5(substr(definition,first,last-first))<>'ee172f0da6cad812896dc467ddc46fae' THEN
   RAISE EXCEPTION 'Unexpected private.stopped_provider_message text';
 END IF;
 EXECUTE overlay(definition placing 'fit.held' FROM first FOR last-first);

 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.stopped_provider_message(uuid,uuid)',
   $old$recorded_at timestamptz; result jsonb; stage uuid;$old$,
   $new$recorded_at timestamptz; result jsonb; stage uuid; fit record; counted jsonb;$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$     -- in it, but only when a message had called it paid by then.
$old$,
   $new$     -- in it, but only when a message had called it paid by then.
     SELECT v.held INTO fit FROM private.refund_total_readings(p_tenant_id,p_event_id,d.id) v;
$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$     cause:=coalesce(cause,'total_incomplete');$old$,
   $new$     IF cause IS NULL THEN
       IF private.refund_total_explained(p_tenant_id,p_event_id,d.id) IS NOT NULL THEN cause:='ready';
       ELSIF jsonb_typeof(obj#>'{refunds,data}') IS DISTINCT FROM 'array' THEN
         counted:=private.refund_total_fit(p_tenant_id,p_event_id,d.id);
         IF counted IS NOT NULL THEN settle:='refunds_fit'; END IF;
       END IF;
     END IF;
     cause:=coalesce(cause,'total_incomplete');$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$   'giftAmount',d.amount,'giftCurrency',d.currency,$old$,
   $new$   'giftAmount',d.amount,'giftCurrency',d.currency,'countedRefunds',counted->'counted','otherRefunds',counted->'others','returnedBy',e.processing_outcome->'returned_by',$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$'amount','currency','giftAmount','giftCurrency'])||jsonb_build_object($old$,
   $new$'amount','currency','giftAmount','giftCurrency','countedRefunds','otherRefunds','returnedBy'])||jsonb_build_object(
      'countedRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'countedRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'countedRefunds') f) END,
      'otherRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'otherRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'otherRefunds') f) END,
      'returnedBy',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'returnedBy' ELSE (stopped.message->'returnedBy')-'amount' END,$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$reinstated_cents bigint; reinstated_ids text[];$old$,
   $new$reinstated_cents bigint; reinstated_ids text[]; total text;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     ELSE
       wait_again:=true;
     END IF;
   END IF;$old$,
   $new$     ELSE
       total:=private.refund_total_explained(p_tenant_id,p_event_id,intake);
       wait_again:=wait_again OR total IS NULL;
     END IF;
   END IF;
   IF NOT wait_again AND NOT review THEN PERFORM private.finish_refund_totals(p_tenant_id,p_event_id,intake); END IF;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     WHEN wait_again THEN 'waiting_for_evidence' ELSE 'applied' END),
   next_attempt_at$old$,
   $new$     WHEN wait_again THEN 'waiting_for_evidence' WHEN total IS NOT NULL THEN 'total_explained' ELSE 'applied' END)
     ||CASE WHEN total IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('total',total) END,
   next_attempt_at$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$   IF status='succeeded' AND r.signed_success_event_id IS NULL
$old$,
   $new$   IF status='succeeded' AND (r.signed_success_event_id IS NULL OR private.message_told_earlier(p_tenant,p_event,r.signed_success_event_id))
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
$old$,
   $new$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
   PERFORM private.keep_earliest_failure(p_tenant,p_event,p_donation,p_object);
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ELSE 'failed' END,last_event_id=p_event
$old$,
   $new$ELSE 'failed' END,last_event_id=p_event,
   earliest_failure_event_id=CASE WHEN status<>'succeeded' THEN p_event END
$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$ PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$old$,
   $new$ IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
   -- The message is never read now. An earlier failure it tells still counts for the totals.
   PERFORM private.keep_earliest_failure(ctx.tenant_id,p_event_id,(message->>'donation')::uuid,m.refund)
     FROM jsonb_array_elements(CASE WHEN e.event_type<>'charge.refunded' THEN jsonb_build_array(e.raw_payload#>'{data,object}')
       WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array' THEN e.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) m(refund);
 END IF;
 PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$new$)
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

COMMENT ON FUNCTION private.refund_total_known(uuid,uuid,uuid) IS
  'The refunds Core holds that may belong to a refund total of the payment provider, with what was known by its second (AL-3702).';
COMMENT ON FUNCTION private.refund_total_fit(uuid,uuid,uuid) IS
  'The refunds known by the second of a total that add up to it, whatever became of them. For a person only (AL-3702).';
COMMENT ON FUNCTION private.follow_refund_totals() IS
  'Ends the refund totals that are explained now, and lists an ended one again when the refund that explained it failed (AL-3702).';

COMMIT;
