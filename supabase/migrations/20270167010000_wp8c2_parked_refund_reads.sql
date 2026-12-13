-- AL-2681 WP8c. Apply before the worker. The previous worker ignores a refund_read
-- claim, which expires without resending money. Stop the schedule on rollback.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role retains USAGE and the same function privileges. issue=AL-2681
-- LOCK-REVIEWED: issue=AL-2681 The refund evidence, signed refund, cash margin and money_due_work edits replace functions without calling them. Up takes only AccessShareLock on donations, donation_saga_outbox and stripe_connect_events and leaves their rows intact.
-- Nullable evidence and constant counters take a brief ACCESS EXCLUSIVE lock on
-- posted_refund_reservations and gift_refunds with no rewrite. Replacing the repair case check
-- takes ACCESS EXCLUSIVE without a scan. Validate under a separate lock later.
-- Function DDL locks catalog objects. No existing event or financial row changes.
-- Read-only committed check:
-- SELECT to_regprocedure('private.record_parked_refund_read(uuid,uuid,integer,jsonb)') IS NOT NULL;
-- If the migration committed but its ledger row is missing, repair the ledger
-- per docs/ops/release-job.md. Otherwise fix the failure before dispatch.
-- Roll back application code with the schedule paused. Keep recorded reads
-- and booked reversals. Correct the database with a forward migration.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- A direct success may arrive after adoption or after its own failure.
-- Keep one reference without changing the first or terminal event, or
-- manufacturing a payment observation for a debit that never happened.
ALTER TABLE private.gift_refunds ADD COLUMN IF NOT EXISTS signed_success_event_id uuid;

ALTER TABLE private.posted_refund_reservations
  ADD COLUMN IF NOT EXISTS read_attempt integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS read_failures integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS read_started_at timestamptz,
  ADD COLUMN IF NOT EXISTS read_lease_until timestamptz,
  ADD COLUMN IF NOT EXISTS read_after timestamptz,
  ADD COLUMN IF NOT EXISTS read_answer jsonb;
GRANT UPDATE (read_attempt,read_failures,read_started_at,read_lease_until,read_after,read_answer)
  ON private.posted_refund_reservations TO tenant_guard;
-- The pre-bound due-work query needs only the schedule, never allocations or evidence.
GRANT SELECT (tenant_id,operation_id,read_after,read_failures)
  ON private.posted_refund_reservations TO service_role;

ALTER TABLE public.payment_repair_cases
  DROP CONSTRAINT payment_repair_cases_resolution_complete_check,
  ADD CONSTRAINT payment_repair_cases_resolution_complete_check CHECK ((
    (resolution IS NULL AND resolution_reason IS NULL AND resolved_by IS NULL
     AND resolved_assignment_id IS NULL AND resolved_at IS NULL AND resolution_details IS NULL)
    OR (resolution IN ('adopted','abandoned','retried') AND resolution_reason IS NOT NULL
     AND resolved_by IS NOT NULL AND resolved_assignment_id IS NOT NULL
     AND resolved_at IS NOT NULL AND resolution_details IS NOT NULL)
    OR (resolution='provider_linked' AND resolution_reason IS NOT NULL
     AND resolved_by IS NULL AND resolved_assignment_id IS NULL AND resolved_at IS NOT NULL
     AND jsonb_typeof(resolution_details)='object'
     AND ((resolution_details ? 'event_id') <> (resolution_details ? 'provider_read_id'))
     AND coalesce(resolution_details->>'event_id',resolution_details->>'provider_read_id')
       ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     AND (resolution_details->>'refund_id') ~ '^re_[A-Za-z0-9]+$')
  ) IS TRUE) NOT VALID;

-- The same predicate drives the staff decision and its affordance. A later
-- signed mark waiting for reduction takes precedence over negative evidence.
CREATE OR REPLACE FUNCTION private.parked_refund_check(p_tenant uuid,p_operation uuid)
RETURNS text LANGUAGE sql STABLE STRICT PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $check$
 SELECT CASE
   WHEN o.status='linked' AND r.read_answer->'refund'->>'id'=o.provider_object_id THEN
     CASE r.state WHEN 'confirmed' THEN 'adopted' WHEN 'released' THEN 'failed' ELSE 'pending' END
   WHEN o.status<>'parked' OR NOT o.outcome_unknown OR r.state<>'held' OR r.refund_id IS NOT NULL THEN NULL
   WHEN b.status='disconnected' THEN 'disconnected'
   WHEN b.status='restricted' THEN 'restricted'
   WHEN b.status IS DISTINCT FROM 'active' OR o.livemode THEN 'conflict'
   WHEN r.read_lease_until>statement_timestamp() THEN 'checking'
   WHEN r.read_failures>=8 THEN 'exhausted'
   WHEN r.read_failures>0 THEN 'retry'
   WHEN r.read_answer ? 'refund' THEN 'conflict'
   WHEN r.read_started_at>=o.send_deadline AND r.read_after>statement_timestamp()
    AND r.read_answer->'complete'='true'::jsonb AND (r.read_answer->>'count') ~ '^[0-9]{1,4}$'
    AND r.read_answer->'attempt'=to_jsonb(r.read_attempt)
    AND r.read_answer->>'account'=o.provider_account_ref
    AND r.read_answer->>'payment_intent'=d.stripe_payment_intent_id
    AND (r.read_answer->>'observed_at')::timestamptz BETWEEN r.read_started_at AND statement_timestamp()
    AND (r.read_answer->>'observed_at')::timestamptz>statement_timestamp()-interval '1 hour'
   THEN CASE WHEN EXISTS (
     SELECT 1 FROM public.stripe_connect_events e
      WHERE e.tenant_id=p_tenant AND e.provider_account_id=o.provider_account_ref AND e.livemode=o.livemode
       AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
       AND (e.raw_payload#>>'{data,object,metadata,asym_operation}'=o.id::text
         OR e.raw_payload#>'{data,object,refunds,data}' @> jsonb_build_array(jsonb_build_object('metadata',jsonb_build_object('asym_operation',o.id))))
   ) THEN 'conflict' ELSE 'absent' END
   ELSE 'scheduled' END
 FROM private.posted_refund_reservations r
 JOIN public.donation_saga_outbox o ON o.tenant_id=r.tenant_id AND o.id=r.operation_id
 JOIN public.donations d ON d.tenant_id=r.tenant_id AND d.id=r.donation_id
   AND d.provider_account_ref=o.provider_account_ref AND d.livemode=o.livemode
   AND d.stripe_payment_intent_id=o.request_params->>'payment_intent'
 JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
   AND b.provider_account_ref=o.provider_account_ref AND b.livemode=o.livemode
 WHERE r.tenant_id=p_tenant AND r.operation_id=p_operation AND o.request_kind='refund'
$check$;

-- The existing claim holds binding, intake and operation, in that order.
-- Reads have a separate fence. They never reopen the send window or count as sends.
CREATE OR REPLACE FUNCTION private.claim_parked_refund_read(p_tenant uuid,p_operation uuid,p_seconds integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $claim$
DECLARE
  work record;
  started timestamptz:=clock_timestamp();
  expires timestamptz:=started+make_interval(secs=>least(p_seconds,120));
BEGIN
  SELECT o.provider_account_ref,d.stripe_payment_intent_id,r.read_attempt,r.read_lease_until,r.read_after,r.read_failures
  INTO work FROM public.donation_saga_outbox o
  JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    AND d.provider_account_ref=o.provider_account_ref AND d.livemode=o.livemode
    AND d.stripe_payment_intent_id=o.request_params->>'payment_intent'
  JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
    AND b.provider_account_ref=o.provider_account_ref AND b.livemode=o.livemode AND b.status='active'
  JOIN private.posted_refund_reservations r ON r.tenant_id=o.tenant_id AND r.operation_id=o.id
    AND r.state='held' AND r.refund_id IS NULL
  WHERE o.tenant_id=p_tenant AND o.id=p_operation AND o.request_kind='refund'
    AND o.status='parked' AND o.outcome_unknown AND NOT o.livemode AND o.send_deadline<=started
    AND o.request_params#>>'{metadata,asym_operation}'=o.id::text
    AND o.request_params#>>'{metadata,asym_intake}'=o.donation_id::text
    AND o.request_params->'amount'=to_jsonb(r.amount)
  FOR NO KEY UPDATE OF r;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF work.read_lease_until>started THEN
    RETURN jsonb_build_object('outcome','held','operation_id',p_operation,'attempt',work.read_attempt,'lease_expires_at',work.read_lease_until);
  END IF;
  IF work.read_failures>=8 OR work.read_after>started THEN RETURN NULL; END IF;
  UPDATE private.posted_refund_reservations
     SET read_attempt=read_attempt+1,read_failures=read_failures+1,
         read_started_at=started,read_lease_until=expires,read_after=expires
   WHERE tenant_id=p_tenant AND operation_id=p_operation;
  RETURN jsonb_build_object('outcome','refund_read','operation_id',p_operation,'attempt',work.read_attempt+1,
    'provider_account',work.provider_account_ref,'payment_intent',work.stripe_payment_intent_id,'livemode',false);
END
$claim$;

CREATE OR REPLACE FUNCTION private.record_parked_refund_read(p_tenant uuid,p_operation uuid,p_attempt integer,p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $report$
DECLARE
  work record;
  observed timestamptz;
  listed jsonb:=p_result->'refunds';
  matched jsonb;
  observed_succeeded jsonb;
  n integer;
  proof jsonb;
  decision text;
BEGIN
  PERFORM b.id FROM public.donation_saga_outbox o
    JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
    WHERE o.tenant_id=p_tenant AND o.id=p_operation AND o.request_kind='refund' FOR SHARE OF b;
  PERFORM d.id FROM public.donation_saga_outbox o JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    WHERE o.tenant_id=p_tenant AND o.id=p_operation AND o.request_kind='refund' FOR NO KEY UPDATE OF d;
  SELECT o.status,o.outcome_unknown,o.send_deadline,o.provider_account_ref,o.currency,d.stripe_payment_intent_id,
    b.status binding,r.donation_id,r.amount,r.state,r.refund_id,r.read_attempt,r.read_failures,r.read_lease_until,r.read_started_at
  INTO work FROM public.donation_saga_outbox o
  JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    AND d.provider_account_ref=o.provider_account_ref AND d.livemode=o.livemode
    AND d.stripe_payment_intent_id=o.request_params->>'payment_intent'
  JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
    AND b.provider_account_ref=o.provider_account_ref AND b.livemode=o.livemode
  JOIN private.posted_refund_reservations r ON r.tenant_id=o.tenant_id AND r.operation_id=o.id
  WHERE o.tenant_id=p_tenant AND o.id=p_operation AND o.request_kind='refund' AND NOT o.livemode
  FOR NO KEY UPDATE OF o,r;
  IF NOT FOUND OR p_attempt IS DISTINCT FROM work.read_attempt THEN
    RAISE EXCEPTION 'stale_attempt' USING ERRCODE='55000';
  END IF;
  observed:=clock_timestamp();
  IF work.status='linked' THEN RETURN jsonb_build_object('outcome','already_linked'); END IF;
  IF (work.status='parked' AND work.outcome_unknown AND work.state='held' AND work.refund_id IS NULL
      AND work.read_lease_until>observed AND work.read_started_at BETWEEN work.send_deadline AND observed) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost' USING ERRCODE='55000';
  END IF;

  -- One malformed row invalidates the entire answer, including an apparent match.
  IF work.binding='active' AND p_result->'complete'='true'::jsonb AND jsonb_typeof(listed)='array'
     AND p_result->>'account'=work.provider_account_ref AND p_result->>'payment_intent'=work.stripe_payment_intent_id THEN
    SELECT count(*),
      (jsonb_agg(f) FILTER (WHERE f#>>'{metadata,asym_operation}'=p_operation::text))->0,
      coalesce(
        jsonb_agg(
          jsonb_build_object(
            'id',f->>'id',
            'amount',CASE WHEN jsonb_typeof(f->'amount')='number' AND f->>'amount' ~ '^[1-9][0-9]{0,14}$'
                          THEN (f->>'amount')::bigint END
          )
          || CASE WHEN jsonb_typeof(f->'metadata')='object' AND f->'metadata'?'asym_operation'
                  THEN jsonb_build_object('operation_id',f#>>'{metadata,asym_operation}')
                  ELSE '{}'::jsonb END
          ORDER BY f->>'id'
        ) FILTER (
          WHERE f->>'status'='succeeded'
            AND coalesce(f#>>'{metadata,asym_operation}','')<>p_operation::text
        ),
        '[]'::jsonb
      )
      INTO n,matched,observed_succeeded FROM jsonb_array_elements(listed) f
    HAVING count(*)<=2000 AND count(DISTINCT f->>'id')=count(*)
      AND count(*) FILTER (WHERE f#>>'{metadata,asym_operation}'=p_operation::text)<=1
      AND coalesce(bool_and((
        f->>'object'='refund' AND f->>'id' ~ '^re_[A-Za-z0-9]+$'
        AND f->>'payment_intent'=work.stripe_payment_intent_id AND f->>'currency'=work.currency
        AND f->>'status' IN ('pending','requires_action','succeeded','failed','canceled')
        AND jsonb_typeof(f->'amount')='number' AND f->>'amount' ~ '^[1-9][0-9]{0,14}$'
        AND (NOT f?'livemode' OR f->'livemode'='false'::jsonb)
        AND (NOT f?'account' OR f->>'account'=work.provider_account_ref)
        AND jsonb_typeof(f->'metadata')='object'
        AND ((NOT (f->'metadata' ?| ARRAY['asym_operation','asym_intake']))
          OR (f#>>'{metadata,asym_operation}' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            AND f#>>'{metadata,asym_intake}'=work.donation_id::text
            AND EXISTS (SELECT 1 FROM private.posted_refund_reservations own
              WHERE own.tenant_id=p_tenant AND own.donation_id=work.donation_id
                AND own.operation_id::text=f#>>'{metadata,asym_operation}' AND f->'amount'=to_jsonb(own.amount)
                AND (own.refund_id IS NULL OR own.refund_id=f->>'id'))))
      ) IS TRUE),true);
  END IF;
  IF n IS NULL THEN
    UPDATE private.posted_refund_reservations
       SET read_lease_until=NULL,read_after=observed+make_interval(secs=>least(3600,30*2^(work.read_failures-1)))
     WHERE tenant_id=p_tenant AND operation_id=p_operation;
    RETURN jsonb_build_object('outcome','parked');
  END IF;

  proof:=jsonb_build_object('id',gen_random_uuid(),'account',work.provider_account_ref,
    'payment_intent',work.stripe_payment_intent_id,'observed_at',observed,'attempt',p_attempt,'complete',true,'count',n);
  IF matched IS NOT NULL THEN proof:=proof||jsonb_build_object('refund',matched); END IF;
  IF observed_succeeded<>'[]'::jsonb THEN proof:=proof||jsonb_build_object('observed_succeeded',observed_succeeded); END IF;
  UPDATE private.posted_refund_reservations SET read_answer=proof,read_lease_until=NULL,
    read_failures=0,read_after=CASE WHEN matched IS NULL THEN observed+interval '1 hour' ELSE 'infinity'::timestamptz END
    WHERE tenant_id=p_tenant AND operation_id=p_operation;
  IF matched IS NULL THEN RETURN jsonb_build_object('outcome','absent'); END IF;
  decision:=private.apply_signed_refund(p_tenant,NULL,matched,work.donation_id,work.stripe_payment_intent_id);
  RETURN jsonb_build_object('outcome',decision);
END
$report$;

REVOKE ALL ON FUNCTION private.parked_refund_check(uuid,uuid),private.claim_parked_refund_read(uuid,uuid,integer),
  private.record_parked_refund_read(uuid,uuid,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.parked_refund_check(uuid,uuid),private.claim_parked_refund_read(uuid,uuid,integer),
  private.record_parked_refund_read(uuid,uuid,integer,jsonb) TO tenant_guard;

-- The same observation window governs both the spending limit and the wait
-- for an unidentified send. A pending observation dates an ID without spending it.
CREATE OR REPLACE FUNCTION private.posted_refund_observations(p_tenant uuid,p_donation uuid)
RETURNS TABLE(refund_id text,cents bigint,seen_at timestamptz,succeeded boolean,marked boolean,
              charge_id text,charge_total bigint,observed_at timestamptz,settled boolean,created_seconds bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $observations$
 SELECT item->>'id',(item->>'amount')::bigint,e.received_at,item->>'status'='succeeded',
   coalesce(item->'metadata'?'asym_operation',false),
   CASE WHEN e.event_type='charge.refunded' THEN obj->>'id' ELSE item->>'charge' END,
   CASE WHEN e.event_type='charge.refunded' AND obj->>'currency'=d.currency
       AND jsonb_typeof(obj->'amount_refunded')='number' AND obj->>'amount_refunded' ~ '^[0-9]{1,15}$'
     THEN CASE WHEN (obj->>'amount_refunded')::bigint<=d.amount THEN (obj->>'amount_refunded')::bigint END END,
   e.event_created_at,e.processing_status='processed',
   CASE WHEN item->>'created' ~ '^[0-9]{1,12}$' THEN (item->>'created')::bigint END
 FROM public.donations d
 CROSS JOIN LATERAL (
   WITH unsettled AS MATERIALIZED (
     SELECT x.* FROM public.stripe_connect_events x
     WHERE x.tenant_id=d.tenant_id AND x.provider_account_id=d.provider_account_ref AND x.livemode=d.livemode
       AND x.processing_status IN ('received','processing','failed','deferred','dead_letter')
       AND x.event_type IN ('refund.created','refund.updated','charge.refund.updated','charge.refunded')
       AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
   )
   SELECT * FROM unsettled
   UNION ALL
   -- A processed event can explain a snapshot, never create a new hold.
   -- Keep the first event, including processed pending observations. Look
   -- up additional successes by ID only when reconciling a charge.
   SELECT x.* FROM public.stripe_connect_events x
   WHERE x.tenant_id=d.tenant_id AND x.provider_account_id=d.provider_account_ref AND x.livemode=d.livemode
     AND x.processing_status='processed' AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
     AND x.id=ANY(ARRAY(
       SELECT f.first_event_id FROM private.gift_refunds f
       WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id
       UNION
       SELECT f.signed_success_event_id FROM private.gift_refunds f
       WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.signed_success_event_id IS NOT NULL
         AND EXISTS (SELECT FROM unsettled WHERE event_type='charge.refunded')
       UNION
       SELECT a.event_id FROM public.payment_observations a
       WHERE a.tenant_id=d.tenant_id AND a.donation_id=d.id AND a.effect_kind='refund_confirmed'
         AND EXISTS (SELECT FROM unsettled WHERE event_type='charge.refunded')))
   UNION ALL
   SELECT x.* FROM public.stripe_connect_events x
   WHERE x.tenant_id=d.tenant_id AND x.provider_account_id=d.provider_account_ref AND x.livemode=d.livemode
     AND x.processing_status='processed' AND x.event_type='charge.refunded'
     AND x.event_created_at>(SELECT min(event_created_at) FROM unsettled WHERE event_type='charge.refunded')
     AND x.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
 ) e
 CROSS JOIN LATERAL (SELECT e.raw_payload#>'{data,object}' AS obj) envelope
 -- Retain the charge even when it carries no usable member.
 LEFT JOIN LATERAL jsonb_array_elements(CASE
   WHEN e.event_type<>'charge.refunded' THEN jsonb_build_array(obj)
   WHEN jsonb_typeof(obj#>'{refunds,data}')='array' THEN obj#>'{refunds,data}' ELSE '[]'::jsonb END) item
   ON item->>'object'='refund' AND (item->>'status' IN ('pending','requires_action','succeeded')
     OR (e.event_type='charge.refunded' AND item->>'status' IN ('failed','canceled')))
   AND item->>'currency'=d.currency AND item->>'id' ~ '^re_[A-Za-z0-9]+$'
   AND (NOT item?'payment_intent' OR item->>'payment_intent'=d.stripe_payment_intent_id)
   AND (NOT item?'livemode' OR item->'livemode'=to_jsonb(d.livemode))
   AND (NOT item?'created' OR (jsonb_typeof(item->'created')='number' AND item->>'created' ~ '^[0-9]{1,12}$'))
   AND (NOT coalesce(item->'metadata'?'asym_operation',false) OR (
     item#>>'{metadata,asym_intake}'=d.id::text AND EXISTS (
       SELECT FROM private.posted_refund_reservations v
       WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.operation_id::text=item#>>'{metadata,asym_operation}'
         AND (v.refund_id IS NULL OR v.refund_id=item->>'id') AND to_jsonb(v.amount)=item->'amount')))
   AND (e.event_type<>'charge.refunded' OR NOT item?'charge' OR item->>'charge'=obj->>'id')
   AND jsonb_typeof(item->'amount')='number' AND CASE WHEN item->>'amount' ~ '^[1-9][0-9]{0,14}$'
     THEN (item->>'amount')::bigint<=d.amount ELSE false END
 WHERE d.tenant_id=p_tenant AND d.id=p_donation
   AND e.event_type IN ('refund.created','refund.updated','charge.refund.updated','charge.refunded')
   AND e.raw_payload->>'id'=e.stripe_event_id AND e.raw_payload->>'type'=e.event_type
   AND e.raw_payload->>'account'=e.provider_account_id AND e.raw_payload->'livemode'=to_jsonb(e.livemode)
   AND (e.event_type<>'charge.refunded' OR (obj->>'object'='charge' AND obj->>'id' ~ '^ch_[A-Za-z0-9]+$'
     AND (NOT obj?'currency' OR obj->>'currency'=d.currency)
     AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(d.livemode))))
$observations$;
REVOKE ALL ON FUNCTION private.posted_refund_observations(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.posted_refund_observations(uuid,uuid) TO tenant_guard;

-- Amend only the named fragments in the replayed definitions, including
-- preceding WP8c follow-ups. Fail on drift. Retain all catalog attributes.
DO $edit$
DECLARE
  body text:=pg_get_functiondef('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)'::regprocedure);
  original text[]:=ARRAY[$old$ SELECT s.provider_account_id,s.livemode,s.event_created_at,s.event_type INTO STRICT e
 FROM public.stripe_connect_events s WHERE s.id=p_event AND s.tenant_id=p_tenant;$old$,
    $old$THEN coalesce(recorded,0) ELSE 0 END) THEN RETURN 'needs_review'; END IF;$old$,
    $old$THEN RETURN 'already_recorded'; END IF;$old$];
  revised text[]:=ARRAY[$new$ IF p_event IS NULL THEN
   SELECT o.provider_account_ref AS provider_account_id,o.livemode,'refund.read'::text AS event_type INTO STRICT e
     FROM private.posted_refund_reservations v
     JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
    WHERE v.tenant_id=p_tenant AND v.donation_id=p_donation AND v.refund_id=refund
      AND v.read_answer->'refund'=p_object AND v.read_answer->>'account'=o.provider_account_ref
      AND v.read_answer->>'payment_intent'=p_pi AND o.status='parked' AND NOT o.livemode;
 ELSE
   SELECT s.provider_account_id,s.livemode,s.event_type INTO STRICT e
   FROM public.stripe_connect_events s WHERE s.id=p_event AND s.tenant_id=p_tenant;
 END IF;$new$,
    $new$THEN coalesce(recorded,0) ELSE 0 END) THEN
   -- A replacement can arrive before the prior refund's failure. While
   -- that debit stands, leave the new success on the ordinary retry path.
   IF gift IS NOT NULL AND status='succeeded' AND p_named IS NULL AND amount<=d.amount AND EXISTS (
     SELECT 1 FROM private.gift_refunds prior
     WHERE prior.tenant_id=p_tenant AND prior.donation_id=p_donation AND prior.refund_id<>refund
       AND prior.state IN ('confirmed','pending')
   ) THEN RETURN 'waiting_for_payment'; END IF;
   RETURN 'needs_review';
 END IF;$new$,
    $new$THEN
   IF status='succeeded' AND r.signed_success_event_id IS NULL
      AND e.event_type IN ('refund.created','refund.updated','charge.refund.updated')
      AND to_jsonb(r.amount)=p_object->'amount'
      AND EXISTS (
        SELECT FROM public.stripe_connect_events direct
        LEFT JOIN public.stripe_connect_events prior ON prior.tenant_id=direct.tenant_id AND prior.id=r.last_event_id
        WHERE direct.tenant_id=p_tenant AND direct.id=p_event
          AND direct.raw_payload->>'id'=direct.stripe_event_id AND direct.raw_payload#>'{data,object}'=p_object
          AND (NOT p_object?'created' OR CASE WHEN jsonb_typeof(p_object->'created')='number'
            AND p_object->>'created' ~ '^[0-9]{1,12}$'
            THEN (p_object->>'created')::bigint<=extract(epoch FROM direct.event_created_at) ELSE false END)
          AND (NOT p_object?'charge' OR (p_object->>'charge' ~ '^ch_[A-Za-z0-9]+$'
            AND p_object->>'charge'=coalesce(CASE WHEN prior.event_type='charge.refunded'
              THEN prior.raw_payload#>>'{data,object,id}' ELSE prior.raw_payload#>>'{data,object,charge}' END,
              p_object->>'charge'))))
   THEN
     UPDATE private.gift_refunds f SET signed_success_event_id=p_event
     WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.account=r.account
       AND f.livemode=r.livemode AND f.refund_id=refund;
   END IF;
   RETURN 'already_recorded';
 END IF;$new$];
BEGIN
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE plpgsql\n',E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER\n');
END
$edit$;

DO $edit$
DECLARE
  body text:=pg_get_functiondef('private.apply_signed_refund(uuid,uuid,jsonb,uuid,text)'::regprocedure);
  original text[]:=ARRAY[$old$ JOIN public.stripe_connect_events e ON e.tenant_id=v.tenant_id AND e.id=p_event AND e.provider_account_id=o.provider_account_ref AND e.livemode=o.livemode
 WHERE v.tenant_id=p_tenant AND v.donation_id=p_donation AND (v.refund_id=reference OR o.id::text=metadata->>'asym_operation')$old$,
    $old$resolution_reason='Linked by signed refund evidence',
     resolved_at=clock_timestamp(),resolution_details=jsonb_build_object('event_id',p_event,'refund_id',reference)$old$,
    $old$AND to_jsonb(v.amount)=p_object->'amount') THEN RETURN 'waiting_for_payment';$old$];
  revised text[]:=ARRAY[$new$ LEFT JOIN public.stripe_connect_events e ON e.tenant_id=v.tenant_id AND e.id=p_event AND e.provider_account_id=o.provider_account_ref AND e.livemode=o.livemode
 WHERE v.tenant_id=p_tenant AND v.donation_id=p_donation AND (v.refund_id=reference OR o.id::text=metadata->>'asym_operation')
   AND (e.id IS NOT NULL OR (p_event IS NULL AND v.read_answer->'refund'=p_object AND o.status='parked'
      AND v.read_answer->>'account'=o.provider_account_ref AND v.read_answer->>'payment_intent'=p_pi))$new$,
    $new$resolution_reason=CASE WHEN p_event IS NULL THEN 'Linked by provider refund list' ELSE 'Linked by signed refund evidence' END,
     resolved_at=clock_timestamp(),resolution_details=CASE WHEN p_event IS NULL THEN
       jsonb_build_object('provider_read_id',(SELECT v.read_answer->>'id' FROM private.posted_refund_reservations v
         WHERE v.tenant_id=p_tenant AND v.operation_id=r.operation_id),'refund_id',reference)
       ELSE jsonb_build_object('event_id',p_event,'refund_id',reference) END$new$,
    $new$AND to_jsonb(v.amount)=p_object->'amount'
       AND NOT EXISTS (SELECT 1 FROM private.posted_refund_observations(p_tenant,p_donation) s
         WHERE s.refund_id=reference AND s.cents=v.amount AND NOT s.marked
         HAVING min(s.seen_at)<o.first_sent_at AND min(s.seen_at)<>o.created_at)) THEN RETURN 'waiting_for_payment';$new$];
BEGIN
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of private.apply_signed_refund(uuid,uuid,jsonb,uuid,text)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE plpgsql\n',E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER\n');
END
$edit$;

-- Like a reviewed dispute, a signed success can precede its ledger entry.
-- Count each provider ID once, including while the retry lease is held. An
-- abbreviated event can describe an unidentified send already reserved here.
-- Overlap at most one such send per ID, without assigning it any gift lines.
DO $edit$
DECLARE
  body text:=pg_get_functiondef('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)'::regprocedure);
  original constant text:=$old$-coalesce(r.pending,0)-coalesce(q.reserved,0)$old$;
  -- The signed refund and dispute reducers serialize on the donation.
  -- Only they supply one provider ID without an attempt or correction.
  -- Keep real holds and debits in force whichever reducer runs first.
  revised constant text:=$new$-coalesce(r.pending,0)-CASE
     WHEN p_attempt IS NULL AND p_posted_total IS NULL
       AND num_nonnulls(p_refund,p_dispute)=1 THEN 0
     ELSE coalesce((
     WITH evidence AS MATERIALIZED (
       SELECT * FROM private.posted_refund_observations(d.tenant_id,d.id)
     ), distinct_refunds AS (
       SELECT DISTINCT ON (s.refund_id) s.refund_id,min(s.seen_at) AS first_seen,s.cents
       FROM evidence s
       WHERE NOT s.marked AND s.refund_id IS DISTINCT FROM p_refund
         AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f
           WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.refund_id=s.refund_id)
         AND NOT EXISTS (SELECT 1 FROM private.posted_refund_reservations v
           WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.refund_id=s.refund_id)
         AND NOT EXISTS (SELECT 1 FROM public.contribution_refund_attempts a
           WHERE a.tenant_id=d.tenant_id AND a.donation_id=d.id AND a.provider_reference_id=s.refund_id
             AND (a.state='claimed' OR a.provider_outcome->>'status' IN ('pending','requires_action','local_update_failed')))
       GROUP BY s.refund_id,s.cents
       HAVING bool_or(s.succeeded AND NOT s.settled)
       ORDER BY s.refund_id,s.cents DESC
     ), arrivals AS MATERIALIZED (
       SELECT r.*,(
         SELECT count(*) FROM private.posted_refund_reservations v
         JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
         WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.state='held'
           AND v.refund_id IS NULL AND v.amount=r.cents AND o.first_sent_at IS NOT NULL
           AND (o.first_sent_at<=r.first_seen OR o.created_at=r.first_seen)
       ) AS sends FROM distinct_refunds r
     ), snapshots AS MATERIALIZED (
       -- A complete, reduced snapshot supersedes older evidence for this
       -- charge. A repeated page or an out-of-order delivery cannot add cash.
       SELECT s.charge_id,s.observed_at,s.charge_total,min(s.seen_at) AS first_seen,
         array_agg(s.refund_id) FILTER (WHERE NOT s.succeeded) AS excluded_ids
       FROM evidence s
       WHERE NOT s.settled AND s.charge_total>0 AND NOT EXISTS (
         SELECT 1 FROM evidence newer WHERE newer.charge_id=s.charge_id
           AND newer.settled AND newer.charge_total IS NOT NULL AND newer.observed_at>s.observed_at)
       GROUP BY s.charge_id,s.observed_at,s.charge_total
     ), failures AS MATERIALIZED (
       -- Signed failure or cancellation events recorded for this charge exclude
       -- the refund ID from explaining snapshots at or after the failure even
       -- when a page omits refunds.data or omits that ID.
       SELECT item->>'id' AS refund_id,
         CASE WHEN e.event_type='charge.refunded' THEN obj->>'id' ELSE item->>'charge' END AS charge_id,
         e.event_created_at AS observed_at,
         (item->>'amount')::bigint AS cents
       FROM public.stripe_connect_events e
       CROSS JOIN LATERAL (SELECT e.raw_payload#>'{data,object}' AS obj) envelope
       CROSS JOIN LATERAL jsonb_array_elements(CASE
         WHEN e.event_type<>'charge.refunded' THEN jsonb_build_array(obj)
         WHEN jsonb_typeof(obj#>'{refunds,data}')='array' THEN obj#>'{refunds,data}' ELSE '[]'::jsonb END) item
       WHERE (EXISTS (SELECT 1 FROM snapshots) OR EXISTS (
           SELECT 1 FROM private.posted_refund_reservations v
           WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id
             AND v.read_answer->'complete'='true'::jsonb
             AND jsonb_typeof(v.read_answer->'observed_succeeded')='array'))
         AND e.tenant_id=d.tenant_id AND e.provider_account_id=d.provider_account_ref AND e.livemode=d.livemode
         AND e.processing_status IN ('received','processing','failed','deferred','dead_letter','processed')
         AND e.event_type IN ('refund.created','refund.updated','refund.failed','charge.refund.updated','charge.refunded')
         AND e.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
         AND e.raw_payload->>'id'=e.stripe_event_id AND e.raw_payload->>'type'=e.event_type
         AND e.raw_payload->>'account'=e.provider_account_id AND e.raw_payload->'livemode'=to_jsonb(e.livemode)
         AND (e.event_type<>'charge.refunded' OR (obj->>'object'='charge' AND obj->>'id' ~ '^ch_[A-Za-z0-9]+$'
           AND (NOT obj?'currency' OR obj->>'currency'=d.currency)
           AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(d.livemode))))
         AND item->>'object'='refund'
         AND ((e.event_type='refund.failed' AND item->>'status'='failed')
           OR (e.event_type<>'refund.failed' AND item->>'status' IN ('failed','canceled')))
         AND item->>'currency'=d.currency AND item->>'id' ~ '^re_[A-Za-z0-9]+$'
         AND (NOT item?'payment_intent' OR item->>'payment_intent'=d.stripe_payment_intent_id)
         AND (NOT item?'livemode' OR item->'livemode'=to_jsonb(d.livemode))
         AND (NOT item?'created' OR (jsonb_typeof(item->'created')='number' AND item->>'created' ~ '^[0-9]{1,12}$'))
         AND (NOT item?'charge' OR item->>'charge' ~ '^ch_[A-Za-z0-9]+$')
         AND (NOT coalesce(item->'metadata'?'asym_operation',false) OR (
           item#>>'{metadata,asym_intake}'=d.id::text AND EXISTS (
             SELECT FROM private.posted_refund_reservations v
             WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.operation_id::text=item#>>'{metadata,asym_operation}'
               AND (v.refund_id IS NULL OR v.refund_id=item->>'id') AND to_jsonb(v.amount)=item->'amount')))
         AND (e.event_type<>'charge.refunded' OR NOT item?'charge' OR item->>'charge'=obj->>'id')
         AND jsonb_typeof(item->'amount')='number' AND CASE WHEN item->>'amount' ~ '^[1-9][0-9]{0,14}$'
           THEN (item->>'amount')::bigint<=d.amount ELSE false END
     ), gaps AS (
       -- An outstanding debit already withholds cash. Once reinstated it can
       -- explain an older total only if that page did not exclude the ID and no
       -- signed failure predates or matches the page.
       SELECT s.charge_total-coalesce(sum(identified.cents) FILTER (WHERE NOT identified.excluded),0) AS missing,
         array_agg(identified.refund_id ORDER BY identified.refund_id) FILTER (WHERE identified.excluded) AS excluded_ids
       FROM snapshots s LEFT JOIN LATERAL (
         SELECT e.refund_id,max(e.cents) AS cents,
           bool_or(f.refund_id IS NULL AND (
             array_position(s.excluded_ids,e.refund_id) IS NOT NULL
             OR EXISTS (
               SELECT 1 FROM failures fl
               WHERE fl.refund_id=e.refund_id AND fl.cents=e.cents
                 AND (fl.charge_id IS NULL OR fl.charge_id=s.charge_id)
                 AND fl.observed_at<=s.observed_at))) AS excluded
         FROM evidence e
         LEFT JOIN private.gift_refunds f ON f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.refund_id=e.refund_id
         LEFT JOIN public.stripe_connect_events terminal ON terminal.tenant_id=f.tenant_id AND terminal.id=f.last_event_id
         LEFT JOIN private.posted_refund_reservations v ON v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.refund_id=e.refund_id
         LEFT JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
         WHERE e.succeeded AND (e.charge_id IS NULL OR e.charge_id=s.charge_id)
           AND (f.refund_id IS NULL OR f.amount=e.cents)
           AND (e.created_seconds IS NULL OR e.created_seconds<=extract(epoch FROM s.observed_at))
           AND (NOT e.marked OR v.amount=e.cents OR f.amount=e.cents)
           AND (o.first_sent_at IS NULL OR o.first_sent_at<=s.first_seen OR o.created_at=s.first_seen)
           AND (f.state IS DISTINCT FROM 'failed' OR (terminal.event_created_at>s.observed_at
             AND array_position(s.excluded_ids,e.refund_id) IS NULL
             AND NOT EXISTS (
               SELECT 1 FROM failures fl
               WHERE fl.refund_id=e.refund_id AND fl.cents=e.cents
                 AND (fl.charge_id IS NULL OR fl.charge_id=s.charge_id)
                 AND fl.observed_at<=s.observed_at)))
         GROUP BY e.refund_id,f.refund_id
       ) identified ON true
       GROUP BY s.charge_id,s.observed_at,s.charge_total
     ), observed_refunds AS MATERIALIZED (
       SELECT obs->>'id' AS refund_id,
         min((v.read_answer->>'observed_at')::timestamptz) AS first_seen,
         max((obs->>'amount')::bigint) AS cents
       FROM private.posted_refund_reservations v
       CROSS JOIN LATERAL jsonb_array_elements(
         CASE WHEN jsonb_typeof(v.read_answer->'observed_succeeded')='array'
              THEN v.read_answer->'observed_succeeded' ELSE '[]'::jsonb END
       ) obs
       WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id
         AND v.read_answer->'complete'='true'::jsonb
         AND v.read_answer->>'account'=d.provider_account_ref
         AND v.read_answer->>'payment_intent'=d.stripe_payment_intent_id
         AND jsonb_typeof(obs)='object'
         AND obs->>'id' ~ '^re_[A-Za-z0-9]+$'
         AND jsonb_typeof(obs->'amount')='number'
         AND CASE WHEN obs->>'amount' ~ '^[1-9][0-9]{0,14}$'
                  THEN (obs->>'amount')::bigint<=d.amount ELSE false END
         AND (obs->>'id') IS DISTINCT FROM p_refund
         AND NOT (obs?'operation_id' AND EXISTS (
           SELECT 1 FROM private.posted_refund_reservations own
           WHERE own.tenant_id=d.tenant_id AND own.donation_id=d.id
             AND own.operation_id::text=obs->>'operation_id' AND own.state='held'))
         AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f
           WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.refund_id=obs->>'id')
         AND NOT EXISTS (SELECT 1 FROM private.posted_refund_reservations rv
           WHERE rv.tenant_id=d.tenant_id AND rv.donation_id=d.id AND rv.refund_id=obs->>'id')
         AND NOT EXISTS (SELECT 1 FROM public.contribution_refund_attempts a
           WHERE a.tenant_id=d.tenant_id AND a.donation_id=d.id AND a.provider_reference_id=obs->>'id'
             AND (a.state='claimed' OR a.provider_outcome->>'status' IN ('pending','requires_action','local_update_failed')))
         AND NOT EXISTS (SELECT 1 FROM distinct_refunds dr WHERE dr.refund_id=obs->>'id')
         AND NOT EXISTS (SELECT 1 FROM failures fl WHERE fl.refund_id=obs->>'id')
         AND NOT EXISTS (
           SELECT 1 FROM public.stripe_connect_events newer
           WHERE newer.tenant_id=d.tenant_id AND newer.provider_account_id=d.provider_account_ref AND newer.livemode=d.livemode
             AND newer.processing_status='processed' AND newer.event_type='charge.refunded'
             AND newer.raw_payload->>'id'=newer.stripe_event_id AND newer.raw_payload->>'type'=newer.event_type
             AND newer.raw_payload->>'account'=newer.provider_account_id AND newer.raw_payload->'livemode'=to_jsonb(newer.livemode)
             AND newer.raw_payload#>>'{data,object,payment_intent}'=d.stripe_payment_intent_id
             AND newer.raw_payload#>'{data,object,refunds,has_more}'='false'::jsonb
             AND newer.event_created_at>(v.read_answer->>'observed_at')::timestamptz
             AND EXISTS (
               SELECT 1 FROM public.stripe_connect_events older
               WHERE older.tenant_id=d.tenant_id AND older.provider_account_id=d.provider_account_ref AND older.livemode=d.livemode
                 AND older.event_type='charge.refunded'
                 AND older.raw_payload#>>'{data,object,id}'=newer.raw_payload#>>'{data,object,id}'
                 AND older.event_created_at<newer.event_created_at)
             AND NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(CASE
                 WHEN jsonb_typeof(newer.raw_payload#>'{data,object,refunds,data}')='array'
                 THEN newer.raw_payload#>'{data,object,refunds,data}' ELSE '[]'::jsonb END) item
               WHERE item->>'id'=obs->>'id' AND item->>'status'='succeeded'))
       GROUP BY obs->>'id'
     ), live_with_read AS (
       SELECT r.refund_id,r.first_seen,r.cents,(
         SELECT count(*) FROM private.posted_refund_reservations v
         JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
         WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.state='held'
           AND v.refund_id IS NULL AND v.amount=r.cents AND o.first_sent_at IS NOT NULL
           AND (o.first_sent_at<=r.first_seen OR o.created_at=r.first_seen)
       ) AS sends
       FROM (
         SELECT r.refund_id,r.first_seen,r.cents FROM arrivals r
         WHERE EXISTS (SELECT 1 FROM observed_refunds)
           AND NOT EXISTS (SELECT 1 FROM failures fl WHERE fl.refund_id=r.refund_id)
         UNION ALL
         SELECT r.refund_id,r.first_seen,r.cents FROM observed_refunds r
       ) r
     ), read_claim AS (
       SELECT CASE WHEN EXISTS (SELECT 1 FROM observed_refunds) THEN greatest(0,
         coalesce((
           SELECT sum(cents*refunds) FROM (
             SELECT cents,greatest(0,max(observed-sends)) AS refunds FROM (
               SELECT cents,sends,count(*) OVER (PARTITION BY cents ORDER BY first_seen) AS observed
               FROM live_with_read
             ) active GROUP BY cents
           ) by_amount
         ),0)-coalesce((
           SELECT sum(f.amount) FROM private.gift_refunds f
           WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id AND f.state='confirmed'
             AND EXISTS (SELECT 1 FROM failures fl WHERE fl.refund_id=f.refund_id AND fl.cents=f.amount)
         ),0)
       ) ELSE 0 END AS cents
     ), claims AS (
       -- Keep the full hold for unbooked IDs. For each short page also
       -- cover its gap with only the IDs that can still be successes on it.
       -- A failed ID may overlap a send, but cannot explain the page total.
       SELECT excluded_ids,max(missing) AS missing FROM gaps WHERE missing>0 GROUP BY excluded_ids
       UNION ALL SELECT NULL::text[],0
     )
     SELECT greatest(
       coalesce((
         SELECT max(c.missing+uncovered.cents) FROM claims c CROSS JOIN LATERAL (
           -- A later send cannot cover an earlier refund. At each arrival keep
           -- the excess over possible sends, counting each send at most once.
           SELECT coalesce(sum(cents*refunds),0) AS cents FROM (
             SELECT cents,greatest(0,max(observed-sends)) AS refunds FROM (
               SELECT cents,sends,count(*) OVER (PARTITION BY cents ORDER BY first_seen) AS observed
               FROM arrivals WHERE array_position(c.excluded_ids,refund_id) IS NULL
             ) active GROUP BY cents
           ) by_amount
         ) uncovered
       ),0),
       (SELECT cents FROM read_claim)
     )
   ),0) END-coalesce(q.reserved,0)$new$;
BEGIN
  IF strpos(body,revised)>0 THEN RETURN; END IF;
  IF cardinality(string_to_array(body,original))<>2 THEN
    RAISE EXCEPTION 'Unexpected definition of private.dispute_cash_margin';
  END IF;
  body:=replace(body,original,revised);
  EXECUTE replace(body,E' LANGUAGE sql\n',E' LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER\n');
END
$edit$;

DO $edit$
DECLARE
  body text:=pg_get_functiondef('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)'::regprocedure);
  original text[]:=ARRAY[$old$  (SELECT 'event_case',c.id,c.created_at FROM public.payment_event_cases c$old$,
    $old$   'refundCanAbandon',CASE WHEN o.request_kind='refund' THEN NOT o.outcome_unknown AND (o.status='dead_letter' OR o.first_sent_at IS NULL) END,$old$];
  revised text[]:=ARRAY[$new$  (SELECT 'operation',rr.operation_id,rr.read_started_at FROM private.posted_refund_reservations rr
   WHERE rr.tenant_id=p_tenant AND rr.read_started_at>statement_timestamp()-interval '1 day'
    AND rr.read_answer->'refund'->>'id'=rr.refund_id
    AND (rr.read_started_at,rr.operation_id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
   ORDER BY rr.read_started_at DESC,rr.operation_id DESC LIMIT p_limit+1)
  UNION ALL
  (SELECT 'event_case',c.id,c.created_at FROM public.payment_event_cases c$new$,
    $new$   'refundCheck',CASE WHEN o.request_kind='refund' THEN private.parked_refund_check(p_tenant,o.id) END,
   'refundCanAbandon',CASE WHEN o.request_kind='refund' THEN
     (NOT o.outcome_unknown AND (o.status='dead_letter' OR o.first_sent_at IS NULL))
     OR private.parked_refund_check(p_tenant,o.id) IS NOT DISTINCT FROM 'absent' END,$new$];
BEGIN
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of private.parked_work_page(uuid,timestamp with time zone,uuid,integer)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE sql\n',E' LANGUAGE sql PARALLEL UNSAFE SECURITY INVOKER\n');
END
$edit$;

DO $edit$
DECLARE
  body text:=pg_get_functiondef('public.money_due_work(integer)'::regprocedure);
  original text[]:=ARRAY[$old$( SELECT 'unpaid'::text AS text,$old$];
  revised text[]:=ARRAY[$new$(SELECT 'refund_operation'::text,o.id,o.tenant_id,o.request_kind
    FROM public.donation_saga_outbox o
    JOIN private.posted_refund_reservations r ON r.tenant_id=o.tenant_id AND r.operation_id=o.id
    JOIN public.donations d ON d.tenant_id=o.tenant_id AND d.id=o.donation_id
    JOIN public.payment_account_bindings b ON b.tenant_id=d.tenant_id AND b.id=d.payment_account_binding_id
      AND b.status='active' AND b.provider_account_ref=o.provider_account_ref AND b.livemode=o.livemode
   WHERE o.kind='provider_request' AND o.status='parked' AND o.request_kind='refund' AND o.outcome_unknown
     AND NOT o.livemode AND o.send_deadline<=statement_timestamp() AND r.read_failures<8
     AND (r.read_after IS NULL OR r.read_after<=statement_timestamp())
   ORDER BY coalesce(r.read_after,o.send_deadline),o.id LIMIT p_limit)
 UNION ALL
 ( SELECT 'unpaid'::text AS text,$new$];
BEGIN
  -- BEGIN ATOMIC is deparsed by PostgreSQL. Its whitespace changes on replay.
  IF strpos(body,'r.read_failures')>0 THEN RETURN; END IF;
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of public.money_due_work(integer)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE sql\n',E' LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER\n');
END
$edit$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $edit$
DECLARE
  body text:=pg_get_functiondef('tenant_guard.claim_provider_operation(uuid,uuid,integer)'::regprocedure);
  original text[]:=ARRAY[$old$  IF v_op.status = 'parked' THEN
    SELECT c.id$old$];
  revised text[]:=ARRAY[$new$  IF v_op.status = 'parked' THEN
    IF v_op.request_kind='refund' AND v_op.outcome_unknown AND v_op.send_deadline<=v_now THEN
      DECLARE reply jsonb;
      BEGIN
        reply:=private.claim_parked_refund_read(p_tenant_id,p_operation_id,p_lease_seconds);
        IF reply IS NOT NULL THEN RETURN reply; END IF;
      END;
    END IF;
    SELECT c.id$new$];
BEGIN
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of tenant_guard.claim_provider_operation(uuid,uuid,integer)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE plpgsql\n',E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE\n');
END
$edit$;

DO $edit$
DECLARE
  body text:=pg_get_functiondef('tenant_guard.record_provider_operation_result(uuid,uuid,integer,jsonb)'::regprocedure);
  original text[]:=ARRAY[$old$  PERFORM tenant_guard.enter(p_tenant_id);$old$];
  revised text[]:=ARRAY[$new$  PERFORM tenant_guard.enter(p_tenant_id);
  IF p_result->>'result'='refund_read' THEN
    RETURN private.record_parked_refund_read(p_tenant_id,p_operation_id,p_attempt,p_result);
  END IF;$new$];
BEGIN
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of tenant_guard.record_provider_operation_result(uuid,uuid,integer,jsonb)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE plpgsql\n',E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE\n');
END
$edit$;

DO $edit$
DECLARE
  body text:=pg_get_functiondef('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure);
  original text[]:=ARRAY[$old$   IF NOT ((op.status='dead_letter' AND NOT op.outcome_unknown) OR (op.first_sent_at IS NULL AND NOT op.outcome_unknown)$old$];
  revised text[]:=ARRAY[$new$   IF NOT ((op.status='dead_letter' AND NOT op.outcome_unknown) OR (op.first_sent_at IS NULL AND NOT op.outcome_unknown)
     OR (op.request_kind='refund' AND private.parked_refund_check(p_tenant_id,p_id)='absent'
       AND EXISTS (SELECT 1 FROM private.posted_refund_reservations fresh WHERE fresh.tenant_id=p_tenant_id
          AND fresh.operation_id=p_id AND fresh.read_after>clock_timestamp()))$new$];
BEGIN
  FOR i IN 1..array_length(original,1) LOOP
    IF strpos(body,revised[i])>0 THEN CONTINUE; END IF;
    IF cardinality(string_to_array(body,original[i]))<>2 THEN
      RAISE EXCEPTION 'Unexpected definition of tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)';
    END IF;
    body:=replace(body,original[i],revised[i]);
  END LOOP;
  EXECUTE replace(body,E' LANGUAGE plpgsql\n',E' LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE\n');
END
$edit$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
