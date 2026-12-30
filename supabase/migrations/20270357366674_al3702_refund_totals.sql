-- EXPAND-EXCEPTION: The revoke removes only the temporary schema CREATE grant made in this transaction to replace a function as its owner. Runtime privileges are unchanged.
-- LOCK-REVIEWED: issue=AL-3702 The patch and opening blocks replace function definitions only. The migration takes AccessShareLock on public.stripe_connect_events while checking definitions and writes no events. Only private.gift_refunds needs AccessExclusiveLock for the new columns, with no rewrite and a five-second lock wait.
-- AL-3702. Reconcile refund totals without a list.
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
--   fits       Exactly one set of distinguishable refunds known by then adds up to it
--              (private.refund_total_fit). The provider doesn't say whether a total falls
--              when a refund fails, or counts one on its way. A person settles by this only
--              after a look at the provider with amounts and currency visible, and never for
--              a total with a list. Giving never does.
--
-- Reconcile totals once the whole message has been applied. A new success as well as a
-- failure can change the sum. Reopen totals whose evidence no longer holds. Outside the
-- reducer, private.follow_refund_totals performs the same check when a refund changes.
--
-- Nothing here records a refund, moves money or calls the payment provider. The new
-- columns do not rewrite old rows. A stopped total may end with the next refund message of its
-- gift or when a person tries it again.
--
-- Rollback is only for a database with no refund records, events, active
-- reservations or provider reads. Once any exist, repair forward.
-- Recovery. This file runs in one transaction. A second run fails at ADD COLUMN, because
-- the column exists, and changes nothing. The check is true only once this file has
-- committed. Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.refund_total_readings(uuid,uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366674.
--
-- Grants: docs/security/function-execute-grants/al-3702-refund-totals.md.
-- Down: rollback_20270357366674_al3702_refund_totals.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The old reducer kept the first failure to arrive and discarded earlier duplicates.
-- A new duplicate can reopen a decision, but can't prove when that old refund first failed.
ALTER TABLE private.gift_refunds ADD COLUMN earliest_failure_event_id uuid,
  ADD COLUMN total_success_event_id uuid,
  ADD COLUMN success_witness_ids uuid[],
  ADD COLUMN failure_tracked_from_start boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN private.gift_refunds.success_witness_ids IS
  'Up to two distinct charges and two distinct creation times, by direct success message ID. A replacement cannot erase a contradiction (AL-3702).';
COMMENT ON COLUMN private.gift_refunds.total_success_event_id IS
  'Earliest retained success for explaining charge totals, including list members. Never a posting or receipt instruction (AL-3702).';
COMMENT ON COLUMN private.gift_refunds.earliest_failure_event_id IS
  'The earliest retained message that called this refund failed or canceled (AL-3702).';
COMMENT ON COLUMN private.gift_refunds.failure_tracked_from_start IS
  'Core tracked the earliest failure from the first transition to failed (AL-3702).';

CREATE FUNCTION private.refund_total_known(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid)
RETURNS TABLE (refund_id text, amount bigint, currency text, state text, made_at timestamptz, made boolean, paid boolean, stood boolean, same_charge boolean, paid_when_settled boolean)
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT f.refund_id,f.amount,f.currency,f.state,told.made_at,coalesce(told.made_at<=t.event_created_at,false),told.paid,
   f.state='confirmed' OR (f.state='failed' AND f.failure_tracked_from_start AND EXISTS (
     SELECT 1 FROM public.stripe_connect_events failure WHERE failure.tenant_id=f.tenant_id
       AND failure.id=f.earliest_failure_event_id AND failure.event_created_at>t.event_created_at)),told.same_charge,told.paid_when_settled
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
     bool_and(m.charge=t.raw_payload#>>'{data,object,id}') AND
       count(DISTINCT m.created_at) FILTER (WHERE m.item->>'status'='succeeded')<=1 AS same_charge,
     -- Older staff decisions did not name the refunds they counted. A
     -- success reduced only after the decision cannot justify keeping it.
     -- processed_at can precede reduction because the first deferral sets it.
     coalesce(bool_or(t.processing_status='ignored' AND t.processing_outcome->>'settled_as'='already_recorded'
       AND m.item->>'status'='succeeded' AND l.processing_status='processed'
       AND l.processed_at<=t.processed_at AND l.updated_at<=t.processed_at),false) AS paid_when_settled
   FROM public.stripe_connect_events l
   CROSS JOIN LATERAL (
     SELECT v AS item,coalesce(v->>'charge',CASE WHEN l.event_type='charge.refunded' THEN l.raw_payload#>>'{data,object,id}' END) AS charge,
       CASE WHEN jsonb_typeof(v->'created')='number' AND v->>'created' ~ '^[0-9]{1,12}$' THEN to_timestamp((v->>'created')::bigint) END AS created_at
     FROM jsonb_array_elements(CASE WHEN l.event_type<>'charge.refunded' THEN jsonb_build_array(l.raw_payload#>'{data,object}')
       WHEN jsonb_typeof(l.raw_payload#>'{data,object,refunds,data}')='array' THEN l.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) v) m
   WHERE l.tenant_id=f.tenant_id AND l.provider_account_id=f.account AND l.livemode=f.livemode
     AND l.raw_payload#>>'{data,object,payment_intent}'=t.raw_payload#>>'{data,object,payment_intent}'
     AND (NOT (l.raw_payload#>'{data,object}')?'livemode' OR l.raw_payload#>'{data,object,livemode}'=to_jsonb(l.livemode))
     AND m.item->>'object'='refund' AND m.item->>'id'=f.refund_id
     AND m.item->>'currency'=f.currency AND m.item->>'amount'=f.amount::text
     AND m.item->>'status' IN ('pending','requires_action','succeeded','failed','canceled')
     AND (NOT m.item?'payment_intent' OR m.item->>'payment_intent'=t.raw_payload#>>'{data,object,payment_intent}')
     AND (NOT m.item?'livemode' OR m.item->'livemode'=to_jsonb(f.livemode))
     AND (NOT coalesce(m.item->'metadata'?'asym_operation',false) OR (
       m.item#>>'{metadata,asym_intake}'=f.donation_id::text AND EXISTS (
         SELECT 1 FROM private.posted_refund_reservations v
         WHERE v.tenant_id=f.tenant_id AND v.donation_id=f.donation_id AND v.refund_id=f.refund_id
           AND v.operation_id::text=m.item#>>'{metadata,asym_operation}' AND v.amount=f.amount)))
     -- An observation can be for a sibling alone. Until the whole list is accepted,
     -- only a refund that kept this message can use its member as evidence.
     AND (l.event_type<>'charge.refunded' OR (
       (NOT m.item?'charge' OR m.item->>'charge'=l.raw_payload#>>'{data,object,id}')
       AND (l.processing_status='processed' OR l.id IN (f.first_event_id,f.last_event_id,f.total_success_event_id,f.earliest_failure_event_id))))
     AND l.id=ANY(ARRAY(SELECT u.id FROM unnest(f.success_witness_ids || ARRAY[f.first_event_id,f.last_event_id,f.signed_success_event_id,f.total_success_event_id,f.earliest_failure_event_id]) u(id)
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
     AND sum(k.amount) FILTER (WHERE k.stood AND CASE
       WHEN k.state='confirmed' THEN k.made
       -- A later success could count when a person settled. Preserve only
       -- those they actually counted, never a failure already known then.
       WHEN t.held_refunds IS NOT NULL THEN k.paid OR (k.made AND t.held_refunds ? k.refund_id)
       ELSE k.paid OR (k.made AND k.paid_when_settled) END)=t.cents,false)
 FROM (SELECT (e.raw_payload#>>'{data,object,amount_refunded}')::bigint AS cents,e.raw_payload#>>'{data,object,currency}' AS currency,
     CASE WHEN e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'
       THEN e.processing_outcome->'held_refunds' END AS held_refunds
   FROM public.stripe_connect_events e WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.event_type='charge.refunded'
     AND e.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$') t
 LEFT JOIN LATERAL private.refund_total_known(p_tenant_id,p_event_id,p_donation_id) k ON k.same_charge IS NOT FALSE -- A refund of another charge says nothing about this one.
 GROUP BY t.cents,t.currency,t.held_refunds
$$;

-- A person can check a total only if exactly one set of refunds could explain it.
-- Try at most 12 refunds known by then. A second match rules out a decision.
-- Include the other refunds of the payment for the comparison with the provider.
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
 ), matches AS MATERIALIZED (
   SELECT array_agg(k.refund_id) AS refunds FROM generate_series(1,(SELECT (1<<count(*)::integer)-1 FROM tried WHERE refunds<=12)) s(members)
   JOIN tried k ON (s.members>>k.place)&1=1
   JOIN public.stripe_connect_events e ON e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$'
   GROUP BY s.members,e.raw_payload
   HAVING sum(k.amount)=(e.raw_payload#>>'{data,object,amount_refunded}')::bigint AND bool_and(k.currency=e.raw_payload#>>'{data,object,currency}')
   LIMIT 2
 )
 -- Keep the references in the same order as the two lists, for the private input to "seen" only.
 SELECT jsonb_build_object('references',jsonb_agg(k.refund_id ORDER BY (k.refund_id=ANY(c.refunds)) DESC,k.made_at,k.refund_id),
   'counted',jsonb_agg(one.refund ORDER BY k.made_at,k.refund_id) FILTER (WHERE k.refund_id=ANY(c.refunds)),
   'others',jsonb_agg(one.refund ORDER BY k.made_at,k.refund_id) FILTER (WHERE k.refund_id<>ALL(c.refunds)))
 FROM matches c CROSS JOIN known k CROSS JOIN LATERAL (SELECT jsonb_build_object('amount',k.amount,'on',k.made_at,'state',k.state) AS refund) one
 HAVING (SELECT count(*) FROM matches)=1
   -- Each amount must be known and in the total's currency. The day is local to the
   -- reader, so it cannot distinguish two refunds reliably, even a later one.
   AND count(k.amount)=count(*) AND min(k.currency)=max(k.currency)
   AND count(*)=count(DISTINCT (k.amount,k.state))
$$;

-- Check a list before retaining it and again before it frees cash. A direct
-- success can name a different charge or date, and a failure can arrive late.
CREATE FUNCTION private.refund_list_stands(p_tenant_id uuid, p_donation_id uuid, p_event_id uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
 SELECT NOT EXISTS (
   SELECT FROM jsonb_array_elements(CASE
       WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array'
       THEN e.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) AS member
   LEFT JOIN private.gift_refunds f ON f.tenant_id=e.tenant_id AND f.donation_id=p_donation_id
     AND f.account=e.provider_account_id AND f.livemode=e.livemode AND f.refund_id=member->>'id'
   LEFT JOIN public.stripe_connect_events terminal ON terminal.tenant_id=f.tenant_id
     AND f.failure_tracked_from_start AND terminal.id=f.earliest_failure_event_id
     AND terminal.provider_account_id=f.account AND terminal.livemode=f.livemode
   WHERE (member->>'charge' IS NOT NULL AND member->>'charge' IS DISTINCT FROM e.raw_payload#>>'{data,object,id}')
      OR (member?'created' AND CASE
            WHEN jsonb_typeof(member->'created')='number' AND member->>'created' ~ '^[0-9]{1,12}$'
            THEN (member->>'created')::bigint>extract(epoch FROM e.event_created_at) ELSE true END)
      OR EXISTS (
        -- The first confirmation may survive only in the payment observation
        -- after a pending refund failed. A later delivery need not mean a later creation.
        SELECT FROM public.stripe_connect_events kept
        CROSS JOIN LATERAL (SELECT kept.raw_payload#>'{data,object}' AS refund) direct
        WHERE kept.tenant_id=f.tenant_id AND kept.provider_account_id=f.account AND kept.livemode=f.livemode
          AND kept.id=ANY(ARRAY(
            SELECT unnest(f.success_witness_ids || ARRAY[f.first_event_id,f.last_event_id,f.signed_success_event_id,f.total_success_event_id])
            UNION SELECT o.event_id FROM public.payment_observations o
             WHERE o.tenant_id=f.tenant_id AND o.donation_id=f.donation_id AND o.effect_kind='refund_confirmed'))
          AND kept.event_type IN ('refund.created','refund.updated','charge.refund.updated')
          AND refund->>'payment_intent'=e.raw_payload#>>'{data,object,payment_intent}'
          AND refund->>'id'=f.refund_id AND refund->>'status'='succeeded'
          AND (refund->>'charge'<>e.raw_payload#>>'{data,object,id}'
            OR CASE WHEN jsonb_typeof(refund->'created')='number' AND refund->>'created' ~ '^[0-9]{1,12}$'
              THEN (refund->>'created')::bigint>extract(epoch FROM e.event_created_at)
                OR refund->'created'<>member->'created' END))
      OR (member->>'status'='succeeded' AND f.state='failed'
          AND (terminal.event_created_at>e.event_created_at) IS NOT TRUE))
 FROM public.stripe_connect_events e
 WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND e.event_type='charge.refunded'
$$;

-- For successes in the same second, keep the one with a creation
-- time. Only it can establish that a refund existed a second earlier.
-- If both have it or neither does, prefer one that identifies the charge.
CREATE FUNCTION private.message_told_earlier(p_tenant_id uuid, p_event_id uuid, p_kept_id uuid, p_refund jsonb)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT EXISTS (SELECT 1 FROM public.stripe_connect_events e JOIN public.stripe_connect_events kept ON kept.tenant_id=e.tenant_id AND kept.id=p_kept_id
   WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id AND (e.event_created_at<kept.event_created_at
     OR (e.event_created_at=kept.event_created_at AND p_refund->>'status'='succeeded'
       AND NOT EXISTS (
         SELECT 1 FROM jsonb_array_elements(CASE WHEN kept.event_type<>'charge.refunded' THEN jsonb_build_array(kept.raw_payload#>'{data,object}')
           WHEN jsonb_typeof(kept.raw_payload#>'{data,object,refunds,data}')='array' THEN kept.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) m
         WHERE m->>'id'=p_refund->>'id' AND m->>'status'='succeeded'
           AND ROW(
             (jsonb_typeof(m->'created')='number' AND m->>'created' ~ '^[0-9]{1,12}$') IS TRUE,
             m->>'charge' IS NOT NULL OR kept.event_type='charge.refunded'
           ) >= ROW(
             (jsonb_typeof(p_refund->'created')='number' AND p_refund->>'created' ~ '^[0-9]{1,12}$') IS TRUE,
             p_refund->>'charge' IS NOT NULL OR e.event_type='charge.refunded'
           )))))
$$;

-- Keep the earliest failure or success. Neither a later failure nor a second
-- list may erase the only evidence that a pending refund was paid in between.
CREATE FUNCTION private.keep_refund_dates(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid, p_object jsonb)
RETURNS void
LANGUAGE sql SET search_path = ''
AS $$
 WITH choice AS MATERIALIZED (
  SELECT f.account,f.livemode,f.refund_id,
    -- The best identified success and the earliest success can both change.
    -- Keep a bounded sample of the signed facts before replacing either one.
    -- Missing values may complement a different delivery, never contradict it.
    CASE WHEN p_object->>'status'='succeeded' AND f.state IN ('confirmed','failed')
      AND e.event_type IN ('refund.created','refund.updated','charge.refund.updated')
      AND e.raw_payload#>'{data,object}'=p_object AND e.raw_payload->>'id'=e.stripe_event_id
      AND (NOT p_object?'charge' OR p_object->>'charge' ~ '^ch_[A-Za-z0-9]+$')
      AND (NOT p_object?'created' OR CASE WHEN jsonb_typeof(p_object->'created')='number'
        AND p_object->>'created' ~ '^[0-9]{1,12}$'
        THEN (p_object->>'created')::bigint<=extract(epoch FROM e.event_created_at) ELSE false END)
    THEN ARRAY(
      WITH direct AS MATERIALIZED (
        SELECT s.id,s.raw_payload#>>'{data,object,charge}' AS charge,s.raw_payload#>>'{data,object,created}' AS created
        FROM public.stripe_connect_events s
        WHERE s.tenant_id=f.tenant_id AND s.provider_account_id=f.account AND s.livemode=f.livemode
          AND s.id=ANY(f.success_witness_ids || ARRAY[f.signed_success_event_id,f.total_success_event_id,p_event_id])
          AND s.event_type IN ('refund.created','refund.updated','charge.refund.updated')
          AND s.raw_payload#>>'{data,object,id}'=f.refund_id AND s.raw_payload#>>'{data,object,status}'='succeeded'
      )
      (SELECT min(id::text)::uuid AS witness FROM direct WHERE charge IS NOT NULL GROUP BY charge ORDER BY charge LIMIT 2)
      UNION
      (SELECT min(id::text)::uuid AS witness FROM direct WHERE created IS NOT NULL GROUP BY created ORDER BY created LIMIT 2)
      ORDER BY witness
    ) ELSE f.success_witness_ids END AS witnesses,
    p_object->>'status' IN ('failed','canceled') AND f.state='failed'
      AND (coalesce(f.earliest_failure_event_id,f.last_event_id) IS NULL
        OR private.message_told_earlier(p_tenant_id,p_event_id,coalesce(f.earliest_failure_event_id,f.last_event_id),p_object)) AS failed,
    p_object->>'status'='succeeded' AND f.state IN ('confirmed','failed')
      AND (e.event_type='charge.refunded' OR (e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'))
      AND (coalesce(f.total_success_event_id,f.signed_success_event_id) IS NULL OR private.message_told_earlier(
        p_tenant_id,p_event_id,coalesce(f.total_success_event_id,f.signed_success_event_id),p_object))
      AND (e.event_type<>'charge.refunded' OR private.refund_list_stands(p_tenant_id,p_donation_id,p_event_id)) AS paid,
    -- A direct message settled by a person skips the reducer. A later
    -- success can supply the missing charge without changing the date.
    p_object->>'status'='succeeded' AND f.state IN ('confirmed','failed')
      AND e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'
      AND e.event_type IN ('refund.created','refund.updated','charge.refund.updated')
      AND p_object->>'charge' ~ '^ch_[A-Za-z0-9]+$'
      AND (kept.raw_payload#>>'{data,object,charge}' IS NULL
        OR private.message_told_earlier(p_tenant_id,p_event_id,f.signed_success_event_id,p_object)) AS identified
   FROM private.gift_refunds f
   JOIN public.stripe_connect_events e ON e.tenant_id=f.tenant_id AND e.id=p_event_id
   LEFT JOIN public.stripe_connect_events kept ON kept.tenant_id=f.tenant_id AND kept.id=f.signed_success_event_id
  WHERE f.tenant_id=p_tenant_id AND f.donation_id=p_donation_id AND f.account=e.provider_account_id AND f.livemode=e.livemode
    AND f.refund_id=p_object->>'id' AND p_object->>'object'='refund'
    AND p_object->'amount'=to_jsonb(f.amount) AND p_object->>'currency'=f.currency
    -- A person may settle a list by its total even when the reducer
    -- refused one member. The decision cannot validate that member.
    AND (NOT (e.raw_payload#>'{data,object}')?'livemode' OR e.raw_payload#>'{data,object,livemode}'=to_jsonb(f.livemode))
    AND (NOT p_object?'livemode' OR p_object->'livemode'=to_jsonb(f.livemode))
    AND (NOT p_object?'payment_intent' OR p_object->>'payment_intent'=e.raw_payload#>>'{data,object,payment_intent}')
    AND (e.event_type<>'charge.refunded' OR NOT p_object?'charge' OR p_object->>'charge'=e.raw_payload#>>'{data,object,id}')
    AND (NOT coalesce(p_object->'metadata'?'asym_operation',false) OR (
      p_object#>>'{metadata,asym_intake}'=f.donation_id::text AND EXISTS (
        SELECT 1 FROM private.posted_refund_reservations v
        WHERE v.tenant_id=f.tenant_id AND v.donation_id=f.donation_id AND v.refund_id=f.refund_id
          AND v.operation_id::text=p_object#>>'{metadata,asym_operation}' AND v.amount=f.amount)))
 )
 UPDATE private.gift_refunds f SET
   success_witness_ids=c.witnesses,
   earliest_failure_event_id=CASE WHEN c.failed THEN p_event_id ELSE f.earliest_failure_event_id END,
   total_success_event_id=CASE WHEN c.paid THEN p_event_id
     WHEN c.identified THEN coalesce(f.total_success_event_id,f.signed_success_event_id)
     ELSE f.total_success_event_id END,
   signed_success_event_id=CASE WHEN c.identified THEN p_event_id ELSE f.signed_success_event_id END
 FROM choice c
 WHERE f.tenant_id=p_tenant_id AND f.donation_id=p_donation_id
   AND f.account=c.account AND f.livemode=c.livemode AND f.refund_id=c.refund_id
   AND (c.failed OR c.paid OR c.identified OR f.success_witness_ids IS DISTINCT FROM c.witnesses)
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
     AND (o.processing_status IN ('deferred','processed')
          OR (o.processing_status='ignored' AND o.processing_outcome->>'settled_as'='already_recorded'))
     AND o.event_created_at>=t.event_created_at
     AND o.raw_payload#>>'{data,object,payment_intent}'=t.raw_payload#>>'{data,object,payment_intent}'
     AND o.raw_payload#>>'{data,object,object}'='charge' AND o.raw_payload#>>'{data,object,currency}'=t.raw_payload#>>'{data,object,currency}'
     AND o.raw_payload->>'account'=o.provider_account_id AND o.raw_payload->'livemode'=to_jsonb(o.livemode)
     AND (NOT (o.raw_payload#>'{data,object}')?'livemode' OR o.raw_payload#>'{data,object,livemode}'=to_jsonb(o.livemode))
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
    AND (NOT (e.raw_payload#>'{data,object}')?'livemode' OR e.raw_payload#>'{data,object,livemode}'=to_jsonb(e.livemode))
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

-- A total may have been covered by a later message. A success may also arrive
-- after the failure and change what was known about earlier seconds. Revisit
-- the whole payment, in either direction. Only this lookup runs as its owner
-- so the payment in the signed payload can use the index from 20270357366579.
CREATE FUNCTION private.ended_refund_totals(p_tenant_id uuid, p_donation_id uuid)
RETURNS SETOF uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
 IF p_tenant_id IS NULL OR p_tenant_id::text IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id',true) THEN
   RAISE EXCEPTION 'ended_refund_totals: another organization is entered' USING ERRCODE='42501';
 END IF;
 RETURN QUERY SELECT e.id
   FROM public.donations d JOIN public.stripe_connect_events e ON e.tenant_id=d.tenant_id
    AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
    AND pg_catalog.left(e.raw_payload#>>'{data,object,payment_intent}',255)=pg_catalog.left(d.stripe_payment_intent_id,255)
    AND e.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
  WHERE d.tenant_id=p_tenant_id AND d.id=p_donation_id AND e.event_type='charge.refunded'
    AND e.processing_status IN ('processed','ignored');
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
DECLARE open_total record; reading text; ended record; failure jsonb; returned_refund text;
BEGIN
 FOR open_total IN SELECT e.id,e.processing_outcome->>'returned_refund' AS returned_refund
     FROM public.donations d JOIN public.stripe_connect_events e ON e.tenant_id=d.tenant_id
     AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
     AND ((e.raw_payload->'data')->'object')->>'payment_intent'=d.stripe_payment_intent_id
     WHERE d.tenant_id=p_tenant_id AND d.id=p_donation_id AND e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
       AND e.event_type LIKE 'charge.refund%' AND e.event_type='charge.refunded' AND e.id IS DISTINCT FROM p_event_id
       AND e.processing_outcome->>'donation_id' IS NOT NULL
     ORDER BY e.id FOR NO KEY UPDATE OF e SKIP LOCKED LOOP
   reading:=private.refund_total_explained(p_tenant_id,open_total.id,p_donation_id);
   IF reading IS NULL THEN
     -- A second failure message for the same refund can move the date
     -- earlier without opening a second task or changing the decision.
     IF open_total.returned_refund IS NOT NULL THEN
       UPDATE public.stripe_connect_events v
          SET processing_outcome=jsonb_set(v.processing_outcome,'{returned_by,failedAt}',to_jsonb(l.event_created_at)),
              updated_at=clock_timestamp()
         FROM private.gift_refunds f JOIN public.stripe_connect_events l
           ON l.tenant_id=f.tenant_id AND l.id=f.earliest_failure_event_id
        WHERE v.tenant_id=p_tenant_id AND v.id=open_total.id
          AND f.tenant_id=v.tenant_id AND f.donation_id=p_donation_id
          AND f.refund_id=open_total.returned_refund AND l.id=p_event_id
          AND v.processing_outcome#>'{returned_by,failedAt}' IS DISTINCT FROM to_jsonb(l.event_created_at);
     END IF;
     CONTINUE;
   END IF;
   UPDATE public.stripe_connect_events v SET processing_status='processed',processed_at=clock_timestamp(),updated_at=clock_timestamp(),
     processing_outcome=(v.processing_outcome-ARRAY['returned_by','returned_refund'])||jsonb_build_object('outcome','total_explained','total',reading,'awaiting_stage',false,'reconciled_by',p_event_id)
    WHERE v.tenant_id=p_tenant_id AND v.id=open_total.id;
   UPDATE public.mission_control_tasks t SET updated_at=clock_timestamp(),
     description='The refunds Core holds explain the total of the payment provider. Review the gift balance and posting status.'
    WHERE t.tenant_id=p_tenant_id AND t.status IN ('open','in_progress') AND t.issue_type IN ('payment_event_deferred','payment_refund_review')
      AND EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=t.tenant_id AND l.task_id=t.id
        AND l.record_type='stripe_connect_event' AND l.record_id=open_total.id::text);
 END LOOP;

 -- A total on its own can cover another, but changes no refund. A signed list
 -- may change several. Report a failure only when this message identifies it.
 IF p_event_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id AND f.donation_id=p_donation_id
      AND (p_event_id IN (f.first_event_id,f.last_event_id,f.signed_success_event_id,f.total_success_event_id,f.earliest_failure_event_id)
           OR p_event_id=ANY(f.success_witness_ids))
 ) THEN RETURN; END IF;
 -- Narrow to this observation before looking up its date. Otherwise a plan
 -- ordered by event time can walk the account's entire message history.
 SELECT jsonb_build_object('amount',f.amount,'failedAt',l.event_created_at),f.refund_id INTO failure,returned_refund
   FROM (
     SELECT f.tenant_id,f.refund_id,f.amount,coalesce(f.earliest_failure_event_id,f.last_event_id) AS failed_event
       FROM private.gift_refunds f
      WHERE f.tenant_id=p_tenant_id AND f.donation_id=p_donation_id AND f.state='failed'
        AND (p_event_id IN (f.last_event_id,f.signed_success_event_id,f.total_success_event_id,f.earliest_failure_event_id)
             OR (p_event_id IS NULL AND f.last_event_id IS NULL))
      OFFSET 0
   ) f LEFT JOIN public.stripe_connect_events l ON l.tenant_id=f.tenant_id AND l.id=f.failed_event
  ORDER BY l.event_created_at,f.refund_id LIMIT 1;
 FOR ended IN SELECT e.id,e.processing_status FROM public.stripe_connect_events e
     WHERE e.tenant_id=p_tenant_id AND e.id=ANY(ARRAY(SELECT private.ended_refund_totals(p_tenant_id,p_donation_id)))
       AND e.event_type='charge.refunded'
       AND ((e.processing_status='processed' AND e.processing_outcome->>'outcome'='total_explained')
         OR (e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'
           -- A list is independent evidence only when its distinct refunds add up,
           -- just as for the original decision in stopped_provider_message.
           AND NOT coalesce(e.raw_payload#>'{data,object,refunds,has_more}' IS DISTINCT FROM 'true'::jsonb
             AND (SELECT count(*)>0 AND count(*)=count(DISTINCT m->>'id')
                     AND sum(CASE WHEN m->>'amount' ~ '^[1-9][0-9]{0,14}$' THEN (m->>'amount')::bigint END)
                       FILTER (WHERE m->>'status'='succeeded')=
                       CASE WHEN e.raw_payload#>>'{data,object,amount_refunded}' ~ '^[0-9]{1,15}$'
                         THEN (e.raw_payload#>>'{data,object,amount_refunded}')::bigint END
                    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array'
                      THEN e.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) m),false)))
     ORDER BY e.id FOR NO KEY UPDATE OF e LOOP
   CONTINUE WHEN private.refund_total_explained(p_tenant_id,ended.id,p_donation_id) IS NOT NULL;
   CONTINUE WHEN ended.processing_status='ignored'
     AND (SELECT r.held FROM private.refund_total_readings(p_tenant_id,ended.id,p_donation_id) r);
   -- A new attempt number, so that a person can decide again and the first decision stays. It
   -- is the last one, so that a new try that finds nothing puts the total back on the list.
   UPDATE public.stripe_connect_events v SET processing_status='deferred',processed_at=NULL,updated_at=clock_timestamp(),
     process_attempts=v.process_attempts+1,max_attempts=v.process_attempts+1,
     processing_outcome=(v.processing_outcome-ARRAY['settled_as','settled_generation','held_refunds','total','reconciled_by','refund_attempt','returned_by','returned_refund'])
       ||jsonb_build_object('donation_id',p_donation_id)
       ||CASE WHEN failure IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('returned_by',failure,'returned_refund',returned_refund) END
    WHERE v.tenant_id=p_tenant_id AND v.id=ended.id;
   PERFORM private.stop_deferred_event(p_tenant_id,ended.id,false);
   UPDATE public.mission_control_tasks t SET description=
     CASE WHEN failure IS NULL THEN 'The recorded refunds changed. ' ELSE 'A refund failed or was canceled. ' END
     ||'The refunds Core holds that were paid back by the time of a total of the payment provider don''t add up to it.'
    WHERE t.tenant_id=p_tenant_id AND t.id=(SELECT (v.processing_outcome->>'task_id')::uuid FROM public.stripe_connect_events v
      WHERE v.tenant_id=p_tenant_id AND v.id=ended.id);
 END LOOP;
END $$;

CREATE FUNCTION private.follow_refund_totals()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE evidence uuid;
BEGIN
 evidence:=CASE
   WHEN NEW.earliest_failure_event_id IS DISTINCT FROM OLD.earliest_failure_event_id THEN NEW.earliest_failure_event_id
   WHEN NEW.total_success_event_id IS DISTINCT FROM OLD.total_success_event_id THEN NEW.total_success_event_id
   WHEN NEW.signed_success_event_id IS DISTINCT FROM OLD.signed_success_event_id THEN NEW.signed_success_event_id
   ELSE NEW.last_event_id END;
 -- No dated or undated failure and no message giving new evidence.
 IF evidence IS NULL AND NEW.state<>'failed' THEN RETURN NULL; END IF;
 -- The reducer reconciles once, after the entire list and its observation.
 -- Don't decide on the temporary sum partway through a list.
 IF EXISTS (SELECT 1 FROM public.stripe_connect_events e WHERE e.tenant_id=NEW.tenant_id AND e.id=evidence
   AND ((e.processing_status='deferred' AND e.processing_outcome->>'outcome'='refund_claimed')
     OR (e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'))) THEN RETURN NULL; END IF;
 PERFORM private.finish_refund_totals(NEW.tenant_id,evidence,NEW.donation_id);
 RETURN NULL;
END $$;

-- Apply the same current field permissions when showing the offer and
-- when acting on it. The page already reads these fields once for all rows.
CREATE FUNCTION private.refund_review_fields(p_message jsonb,p_fields text[])
RETURNS jsonb
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT CASE WHEN p_message->>'settle'='refunds_fit'
                   AND (ARRAY['amount','currency'] <@ p_fields) IS NOT TRUE
   THEN (p_message-'settle')||jsonb_build_object('seen',
     encode(sha256(convert_to('withheld:'||(p_message->>'seen'),'UTF8')),'hex'))
   ELSE p_message END
$$;

REVOKE ALL ON FUNCTION private.refund_review_fields(jsonb,text[]) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_review_fields(jsonb,text[]) TO tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_readings(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_known(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_fit(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.later_refund_totals(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.ended_refund_totals(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_list_stands(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.message_told_earlier(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.keep_refund_dates(uuid,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.refund_total_explained(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.finish_refund_totals(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
REVOKE ALL ON FUNCTION private.follow_refund_totals() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_total_readings(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_total_known(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.later_refund_totals(uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.ended_refund_totals(uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_list_stands(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.message_told_earlier(uuid,uuid,uuid,jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.keep_refund_dates(uuid,uuid,uuid,jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.refund_total_explained(uuid,uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.finish_refund_totals(uuid,uuid,uuid) TO tenant_guard;

CREATE TRIGGER follow_refund_totals AFTER INSERT OR UPDATE OF state,last_event_id,signed_success_event_id,total_success_event_id,earliest_failure_event_id ON private.gift_refunds
 FOR EACH ROW EXECUTE FUNCTION private.follow_refund_totals();

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE change record; definition text; edit text[]; first integer; last integer;
BEGIN
 FOR change IN SELECT v.target,array_agg(ARRAY[v.old_text,v.new_text]) AS edits FROM (VALUES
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
         IF counted IS NOT NULL THEN
           settle:='refunds_fit';
         END IF;
       END IF;
     END IF;
     cause:=coalesce(cause,'total_incomplete');$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$'payload',e.payload_sha256))::text$old$,
   $new$'payload',e.payload_sha256)
     ||jsonb_strip_nulls(jsonb_build_object('refunds',counted->'references')))::text$new$),
  ('private.stopped_provider_message(uuid,uuid)',
   $old$   'giftAmount',d.amount,'giftCurrency',d.currency,$old$,
   $new$   'giftAmount',d.amount,'giftCurrency',d.currency,'countedRefunds',counted->'counted','otherRefunds',counted->'others','returnedBy',coalesce((
     SELECT jsonb_set(e.processing_outcome->'returned_by','{failedAt}',to_jsonb(earlier.event_created_at))
     FROM private.gift_refunds failed
     JOIN public.stripe_connect_events earlier ON earlier.tenant_id=failed.tenant_id AND earlier.id=failed.earliest_failure_event_id
     WHERE failed.tenant_id=p_tenant_id AND failed.donation_id=d.id
       AND failed.refund_id=e.processing_outcome->>'returned_refund' AND failed.state='failed'
       AND earlier.event_created_at IS NOT NULL
       AND (e.processing_outcome#>>'{returned_by,failedAt}' IS NULL
         OR earlier.event_created_at<(e.processing_outcome#>>'{returned_by,failedAt}')::timestamptz)
   ),e.processing_outcome->'returned_by'),$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$private.stopped_provider_message(p_tenant,p.id) AS message$old$,
   $new$private.refund_review_fields(private.stopped_provider_message(p_tenant,p.id),v.fields) AS message$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$message:=private.stopped_provider_message(ctx.tenant_id,p_event_id);$old$,
   $new$message:=private.refund_review_fields(private.stopped_provider_message(ctx.tenant_id,p_event_id),private.parked_visible_fields());$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$'amount','currency','giftAmount','giftCurrency'])||jsonb_build_object($old$,
   $new$'amount','currency','giftAmount','giftCurrency','countedRefunds','otherRefunds','returnedBy'])||jsonb_build_object(
      'countedRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'countedRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'countedRefunds') f) END,
      'otherRefunds',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'otherRefunds'
        ELSE (SELECT jsonb_agg(f-'amount') FROM jsonb_array_elements(stopped.message->'otherRefunds') f) END,
      'returnedBy',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'returnedBy' ELSE (stopped.message->'returnedBy')-'amount' END,$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$terminal.id=f.last_event_id$old$,
   $new$f.failure_tracked_from_start AND terminal.id=f.earliest_failure_event_id$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     IF obj->>'object' IS DISTINCT FROM 'charge' THEN review:=true; END IF;$old$,
   $new$     IF obj->>'object' IS DISTINCT FROM 'charge'
        OR (obj?'livemode' AND obj->'livemode' IS DISTINCT FROM pg_catalog.to_jsonb(e.livemode))
        OR EXISTS (
          SELECT FROM pg_catalog.jsonb_array_elements(CASE WHEN jsonb_typeof(obj#>'{refunds,data}')='array'
            THEN obj#>'{refunds,data}' ELSE '[]'::jsonb END) AS member
           WHERE member->>'charge' IS NOT NULL AND member->>'charge' IS DISTINCT FROM obj->>'id')
     THEN review:=true;
     ELSIF jsonb_typeof(obj#>'{refunds,data}')='array'
        AND NOT private.refund_list_stands(p_tenant_id,intake,p_event_id) THEN
       wait_again:=true;
     END IF;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$ IF NOT wait_again AND NOT review AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f$old$,
   $new$ IF intake IS NOT NULL AND items IS NOT NULL THEN
   PERFORM private.finish_refund_totals(p_tenant_id,p_event_id,intake);
 END IF;
 IF NOT wait_again AND NOT review AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f$new$),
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
   END IF;$new$),
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$     WHEN wait_again THEN 'waiting_for_evidence' ELSE 'applied' END),
   next_attempt_at$old$,
   $new$     WHEN wait_again THEN 'waiting_for_evidence' WHEN total IS NOT NULL THEN 'total_explained' ELSE 'applied' END)
     ||CASE WHEN total IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('total',total) END,
   next_attempt_at$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$   IF status='succeeded' AND r.signed_success_event_id IS NULL
$old$,
   $new$   IF status='succeeded'
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$     UPDATE private.gift_refunds f SET signed_success_event_id=p_event
     WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.account=r.account
       AND f.livemode=r.livemode AND f.refund_id=refund;$old$,
   $new$     -- A duplicate can have the creation time while another names the charge.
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
       AND (f.signed_success_event_id,f.total_success_event_id) IS DISTINCT FROM (choice.identified,choice.earliest);$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
$old$,
   $new$ IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN
   PERFORM private.keep_refund_dates(p_tenant,p_event,p_donation,p_object);
$new$),
  ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)',
   $old$ELSE 'failed' END,last_event_id=p_event
$old$,
   $new$ELSE 'failed' END,last_event_id=p_event,
   total_success_event_id=CASE WHEN status='succeeded' THEN p_event ELSE f.total_success_event_id END,
   earliest_failure_event_id=CASE WHEN status<>'succeeded' THEN p_event END,
   failure_tracked_from_start=status<>'succeeded' AND p_event IS NOT NULL
$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$ pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF p_choice?'identify' THEN$old$,
   $new$ -- The command has locked the event and handled replays. A failure may hold the gift
 -- and need this ended total back. Reject stale work before waiting for any more locks.
 IF e.event_type='charge.refunded' AND e.processing_status IN ('processed','ignored') THEN
   RAISE EXCEPTION 'Message changed' USING ERRCODE='55000',HINT='PARKED_GENERATION_CHANGED';
 END IF;
 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF p_choice?'identify' THEN$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$ PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$old$,
   $new$ IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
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
 PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,$new$)
 ) AS v(target,old_text,new_text) GROUP BY v.target LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   -- Both decisions now use the same sum over the refunds Core holds.
   IF change.target='private.stopped_provider_message(uuid,uuid)' THEN
     first:=strpos(definition,'(SELECT sum(f.amount)=v_amount AND min(f.currency)=v_currency');
     last:=strpos(definition,E') IS TRUE THEN\n       cause:=''already_recorded'';');
     IF first=0 OR last<first OR pg_catalog.md5(substr(definition,first,last-first))<>'ee172f0da6cad812896dc467ddc46fae' THEN
       RAISE EXCEPTION 'Unexpected private.stopped_provider_message text';
     END IF;
     definition:=overlay(definition placing 'fit.held' FROM first FOR last-first);
   END IF;
   FOREACH edit SLICE 1 IN ARRAY change.edits LOOP
     IF length(definition)-length(replace(definition,edit[1],''))<>length(edit[1]) THEN
       RAISE EXCEPTION 'Unexpected % text',change.target;
     END IF;
     definition:=replace(definition,edit[1],edit[2]);
   END LOOP;
   -- Only its owner may replace a function, and those of tenant_guard have their own.
   IF starts_with(change.target,'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
   EXECUTE definition;
   RESET ROLE;
 END LOOP;
END $patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

-- The opening balance and the check for later changes must use the same
-- provider dates, even when a charge list supplied the earlier evidence.
DO $opening$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.gift_refund_answers(private.gift_refunds)',
   $old$e.id IN (p_refund.first_event_id, p_refund.last_event_id,
                      p_refund.signed_success_event_id)$old$,
   $new$e.id IN (p_refund.first_event_id, p_refund.last_event_id,
                      p_refund.signed_success_event_id, p_refund.total_success_event_id,
                      p_refund.earliest_failure_event_id)$new$),
  ('private.accounting_gift_changes_since(uuid,uuid,date)',
   $old$AND (o.provider_created_at AT TIME ZONE v_zone)::DATE >= p_from$old$,
   $new$AND (o.provider_created_at AT TIME ZONE v_zone)::DATE >= p_from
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
                  ((f.event_created_at AT TIME ZONE v_zone)::DATE < p_from) IS TRUE))$new$)
 ) AS v(target,old_text,new_text) LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   IF length(definition)-length(replace(definition,change.old_text,''))<>length(change.old_text) THEN
     RAISE EXCEPTION 'Unexpected % text',change.target;
   END IF;
   EXECUTE replace(definition,change.old_text,change.new_text);
 END LOOP;
END $opening$;

COMMENT ON FUNCTION private.refund_total_known(uuid,uuid,uuid) IS
  'The refunds Core holds that may belong to a refund total of the payment provider, with what was known by its second (AL-3702).';
COMMENT ON FUNCTION private.refund_total_fit(uuid,uuid,uuid) IS
  'The refunds known by the second of a total that add up to it, whatever became of them. For a person only (AL-3702).';
COMMENT ON FUNCTION private.follow_refund_totals() IS
  'Ends the refund totals that are explained now, and lists an ended one again when the refund that explained it failed (AL-3702).';

-- A failure settled as already recorded leaves the open messages. Also read
-- those failures when an upgrade left no retained date. Match a returned
-- refund by charge and date. Where either field is absent, a complete read
-- can identify a previously posted refund for the cash calculation only.
-- Neither path overrides a contradictory charge or date.
-- A lower total can release cash held for an older snapshot or a provider
-- read only when the reducer accepted a complete list of refunds.
DO $cash$
DECLARE change record; definition text; target_function text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  ('private.record_parked_refund_read(uuid,uuid,integer,jsonb)',
   $old$          || CASE WHEN jsonb_typeof(f->'metadata')='object' AND f->'metadata'?'asym_operation'$old$,
   $new$          -- Older callers omitted the key even when they saw a charge.
          || CASE WHEN f?'charge' THEN jsonb_build_object('charge',f->'charge','created',f->'created')
                  ELSE '{}'::jsonb END
          || CASE WHEN jsonb_typeof(f->'metadata')='object' AND f->'metadata'?'asym_operation'$new$),
  ('private.record_parked_refund_read(uuid,uuid,integer,jsonb)',
   $old$AND (NOT f?'account' OR f->>'account'=work.provider_account_ref)$old$,
   $new$AND (NOT f?'account' OR f->>'account'=work.provider_account_ref)
        AND (NOT f?'charge' OR f->'charge'='null'::jsonb OR f->>'charge' ~ '^ch_[A-Za-z0-9]+$')
        AND (NOT f?'created' OR (jsonb_typeof(f->'created')='number' AND f->>'created' ~ '^[0-9]{1,12}$'))$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$e.event_created_at,e.processing_status='processed',$old$,
   $new$e.event_created_at,e.processing_status IN ('processed','ignored'),$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$AND x.processing_status='processed' AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id$old$,
   $new$AND (x.processing_status='processed' OR (
       x.processing_status='ignored' AND x.processing_outcome->>'settled_as'='already_recorded'
       AND x.event_type IN ('refund.created','refund.updated','charge.refund.updated')))
     AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$SELECT f.signed_success_event_id FROM private.gift_refunds f
       WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.signed_success_event_id IS NOT NULL$old$,
   $new$SELECT kept.id FROM private.gift_refunds f
       CROSS JOIN LATERAL (VALUES (f.signed_success_event_id),(f.total_success_event_id)) AS kept(id)
       WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND kept.id IS NOT NULL$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$AND e.processing_status IN ('received','processing','failed','deferred','dead_letter','processed')$old$,
   $new$AND (e.processing_status IN ('received','processing','failed','deferred','dead_letter','processed')
              OR (e.processing_status='ignored' AND e.processing_outcome->>'settled_as'='already_recorded'))$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$     ), failures AS MATERIALIZED (
       -- Signed failure or cancellation events recorded for this charge exclude
       -- the refund ID from explaining snapshots at or after the failure even
       -- when a page omits refunds.data or omits that ID.
       SELECT item->>'id' AS refund_id,$old$,
   $new$     ), reported AS MATERIALIZED (
       -- Reuse the signed messages for this payment. A third success can
       -- carry a creation date absent from both retained success messages.
       SELECT item->>'id' AS refund_id, item->>'status' AS refund_status,$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$OR (e.event_type<>'refund.failed' AND item->>'status' IN ('failed','canceled')))$old$,
   $new$OR (e.event_type<>'refund.failed' AND item->>'status' IN ('failed','canceled'))
           OR (item->>'status'='succeeded' AND e.event_type<>'refund.failed'
             AND (e.processing_status='processed' OR (e.processing_status='ignored' AND e.event_type<>'charge.refunded'))))$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$e.event_created_at AS observed_at,
         (item->>'amount')::bigint AS cents$old$,
   $new$e.event_created_at AS observed_at,
         CASE WHEN item->>'created' ~ '^[0-9]{1,12}$' THEN (item->>'created')::bigint END AS created_seconds,
         (item->>'amount')::bigint AS cents$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$     ), gaps AS ($old$,
   $new$     ), failures AS MATERIALIZED (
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
     ), gaps AS ($new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$WHERE e.succeeded AND (e.charge_id IS NULL OR e.charge_id=s.charge_id)$old$,
   $new$WHERE e.succeeded AND (e.charge_id IS NULL OR e.charge_id=s.charge_id)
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
                   OR read_created>extract(epoch FROM s.observed_at) OR read_created<>e.created_seconds))))$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$OR (terminal.event_created_at>s.observed_at$old$,
   $new$OR (terminal.event_created_at>s.observed_at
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
                   AND bool_or(member->>'id'=e.refund_id AND member->'amount'=to_jsonb(e.cents)))))$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$terminal.id=f.last_event_id$old$,
   $new$f.failure_tracked_from_start AND terminal.id=f.earliest_failure_event_id$new$),
  ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)',
   $old$AND newer.raw_payload#>'{data,object,refunds,has_more}'='false'::jsonb$old$,
   $new$AND newer.raw_payload#>'{data,object,refunds,has_more}'='false'::jsonb
             AND jsonb_typeof(newer.raw_payload#>'{data,object,refunds,data}')='array'
             -- Old reads discarded the charge. A list for one charge cannot
             -- rule out a payment-wide observation with no retained scope.
             AND obs?'charge'
             AND (obs->>'charge' IS NULL OR obs->>'charge'=newer.raw_payload#>>'{data,object,id}')
             AND private.refund_list_stands(d.tenant_id,d.id,newer.id)$new$),
  ('private.posted_refund_observations(uuid,uuid)',
   $old$CASE WHEN e.event_type='charge.refunded' AND obj->>'currency'=d.currency$old$,
   $new$CASE WHEN e.event_type='charge.refunded' AND obj->>'currency'=d.currency
       AND (e.processing_status<>'processed' OR (jsonb_typeof(obj#>'{refunds,data}')='array'
         AND private.refund_list_stands(d.tenant_id,d.id,e.id)
         AND (NOT (obj->'refunds'?'has_more') OR obj#>'{refunds,has_more}'='false'::jsonb)))$new$)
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

COMMIT;
