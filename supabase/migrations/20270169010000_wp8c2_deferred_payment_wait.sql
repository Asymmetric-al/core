-- AL-2681 WP8c. One unmatched case per tenant, account, mode and payment.
-- LOCK-REVIEWED: issue=AL-2681 The money_due_work and both deferred reducer patches only replace function definitions. Replay takes AccessShareLock on donations, staged_gifts, posted_gifts and stripe_connect_events without running those bodies or rewriting those tables.
-- EXPAND-EXCEPTION: Revoking CREATE on schema tenant_guard only removes the temporary grant to tenant_guard in this transaction. The running release has no such privilege and retains its function access. issue=AL-2681
-- ACCESS EXCLUSIVE on payment_event_cases for the two expanded checks, including
-- validation until commit. The 5s timeout bounds acquisition, not the scans.
-- No event rewrite at deploy. Over-budget rows terminate on their next due pass.
-- Down: pause both deferred workers with the WP8c refund and dispute rollback
-- scripts. Keep the signed evidence, case resolutions and monotone generations.
-- Roll forward with corrected definitions before resuming.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- An automatic match is evidence of a staged payment, never a staff decision.
-- Keep the all-or-nothing actor requirement on every existing resolution.
ALTER TABLE public.payment_event_cases
 DROP CONSTRAINT payment_event_cases_resolution_value_check,
 DROP CONSTRAINT payment_event_cases_resolution_complete_check,
 ADD CONSTRAINT payment_event_cases_resolution_value_check CHECK (
   resolution IN ('adopted','refunded','dismissed','matched')
 ) NOT VALID,
 ADD CONSTRAINT payment_event_cases_resolution_complete_check CHECK ((
   (resolution IS NULL AND resolution_reason IS NULL AND resolved_by IS NULL
    AND resolved_assignment_id IS NULL AND resolved_at IS NULL AND resolution_details IS NULL)
   OR (resolution IS NOT NULL AND resolution_reason IS NOT NULL AND resolved_at IS NOT NULL
       AND resolution_details IS NOT NULL AND (
     (resolution<>'matched' AND resolved_by IS NOT NULL AND resolved_assignment_id IS NOT NULL)
     OR (resolution='matched' AND resolved_by IS NULL AND resolved_assignment_id IS NULL
         AND kind='unmatched_payment' AND provenance='event' AND donation_id IS NULL
         AND resolution_details->>'staged_gift_id' IS NOT NULL
         AND resolution_details->>'donation_id' IS NOT NULL)
   ))
 ) IS TRUE) NOT VALID;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_resolution_value_check;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_resolution_complete_check;
GRANT UPDATE(status,completed_at,title) ON public.mission_control_tasks TO tenant_guard;
-- Use stage creation or the exact creating event for unflagged claims.
-- A later edit or an unrelated payment observation is insufficient.
GRANT SELECT(created_at) ON public.staged_gifts TO tenant_guard;

-- Share the existing intake task rules between initial deferral and late
-- attachment. The caller holds the account or intake lock, respectively.
CREATE OR REPLACE FUNCTION private.deferred_payment_task(
 p_tenant_id uuid, p_event_id uuid, v_intake uuid, v_pi text
) RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE v_event public.stripe_connect_events%ROWTYPE; v_task uuid; previous uuid; parked uuid;
BEGIN
  SELECT * INTO STRICT v_event FROM public.stripe_connect_events
   WHERE tenant_id=p_tenant_id AND id=p_event_id;
  IF v_intake IS NOT NULL AND v_event.processing_status='deferred'
     AND v_event.processing_outcome->>'donation_id' IS NULL THEN
    -- The gift can first be seen at claim or under the reducer's intake lock.
    -- A completed task is still a path to the case, never its live owner.
    previous:=(v_event.processing_outcome->>'task_id')::uuid;
    SELECT c.id INTO parked FROM public.payment_event_cases c
      JOIN public.mission_control_task_links l ON l.tenant_id=c.tenant_id AND l.record_type='payment_event_case'
        AND l.record_id=c.id::text AND l.relationship='deferred_payment_unmatched'
     WHERE c.tenant_id=p_tenant_id AND l.task_id=previous AND c.kind='unmatched_payment' AND c.payment_object_id=v_pi;
    IF parked IS NOT NULL THEN
      UPDATE public.payment_event_cases c SET resolution='matched',resolution_reason='Core staged the matching payment',
        resolution_details=jsonb_build_object('donation_id',v_intake,'staged_gift_id',s.id),
        resolved_at=clock_timestamp()
       FROM public.staged_gifts s
       WHERE c.tenant_id=p_tenant_id AND c.id=parked AND c.resolved_at IS NULL
         AND s.tenant_id=p_tenant_id AND s.donation_id=v_intake;
      IF FOUND THEN
        UPDATE public.mission_control_tasks t SET status='completed',completed_at=clock_timestamp(),
          description='Core matched this payment to a staged gift. Follow the refund or dispute on the gift.'
         FROM public.mission_control_task_links l
         WHERE l.tenant_id=p_tenant_id AND l.record_type='payment_event_case' AND l.record_id=parked::text
           AND l.relationship='deferred_payment_unmatched' AND t.tenant_id=l.tenant_id AND t.id=l.task_id
           AND t.status IN ('open','in_progress');
      END IF;
    ELSE
      UPDATE public.mission_control_tasks t SET status='completed',completed_at=clock_timestamp(),
        description='Core found the payment intake. Follow the refund or dispute on the gift.'
       WHERE t.tenant_id=p_tenant_id AND t.id=previous AND t.status IN ('open','in_progress')
         AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=p_tenant_id
           AND l.task_id=t.id AND l.record_type='donation');
    END IF;
  END IF;
  IF v_intake IS NULL AND v_pi IS NOT NULL THEN
    -- Both deferral and exhaustion hold the same payment lock before
    -- choosing a live task. Recheck its status under the row lock.
    SELECT t.id INTO v_task
      FROM public.stripe_connect_events prior
      JOIN public.mission_control_tasks t ON t.tenant_id=prior.tenant_id
       AND t.id=(prior.processing_outcome->>'task_id')::uuid
     WHERE prior.tenant_id=p_tenant_id AND prior.provider_account_id=v_event.provider_account_id
       AND prior.livemode=v_event.livemode AND prior.processing_status='deferred'
       AND prior.raw_payload#>>'{data,object,payment_intent}'=v_pi
       AND t.issue_type IN ('payment_unmatched','payment_dispute','payment_event_deferred','payment_refund_review')
       AND t.status IN ('open','in_progress')
     ORDER BY (t.issue_type='payment_unmatched') DESC,t.created_at,t.id LIMIT 1 FOR NO KEY UPDATE OF t;
  ELSIF v_event.event_type LIKE 'charge.dispute.%' THEN
    SELECT t.id INTO v_task
      FROM public.mission_control_tasks t
      JOIN public.mission_control_task_links l ON l.tenant_id=t.tenant_id AND l.task_id=t.id AND l.record_type='stripe_connect_event'
      JOIN public.stripe_connect_events prior ON prior.tenant_id=t.tenant_id AND prior.id::text=l.record_id
     WHERE t.tenant_id=p_tenant_id AND t.status IN ('open','in_progress') AND t.issue_type IN ('payment_dispute','payment_event_deferred','payment_refund_review')
       AND prior.event_type LIKE 'charge.dispute.%' AND prior.provider_account_id=v_event.provider_account_id AND prior.livemode=v_event.livemode
       AND prior.raw_payload#>>'{data,object,id}'=v_event.raw_payload#>>'{data,object,id}'
       AND prior.raw_payload#>>'{data,object,payment_intent}' IS NOT DISTINCT FROM v_pi
       -- An unmatched task can contain several dispute IDs. Only a task
       -- already attached to this gift can represent a particular dispute.
       AND (v_intake IS NULL OR EXISTS (
         SELECT 1 FROM public.mission_control_task_links gift
          WHERE gift.tenant_id=t.tenant_id AND gift.task_id=t.id
            AND gift.record_type='donation' AND gift.record_id=v_intake::text))
     ORDER BY t.created_at,t.id LIMIT 1;
  END IF;
  IF v_task IS NULL AND v_intake IS NOT NULL THEN
    SELECT l.task_id
      INTO v_task
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.tenant_id = l.tenant_id AND t.id = l.task_id
     WHERE l.tenant_id = p_tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_intake::TEXT
       AND t.status IN ('open','in_progress')
       AND (t.issue_type IN ('payment_event_deferred','payment_refund_review') OR (v_event.event_type NOT LIKE 'charge.dispute.%'
              AND t.issue_type='payment_dispute'))
       -- A refund-only task can take the first dispute for this gift. Another
       -- dispute identity needs its own task; an exact match was tried above.
       AND (v_event.event_type NOT LIKE 'charge.dispute.%' OR NOT EXISTS (
         SELECT 1 FROM public.mission_control_task_links prior_link JOIN public.stripe_connect_events prior
          ON prior.tenant_id=prior_link.tenant_id AND prior.id::text=prior_link.record_id
         WHERE prior_link.tenant_id=t.tenant_id AND prior_link.task_id=t.id
          AND prior_link.record_type='stripe_connect_event' AND prior.event_type LIKE 'charge.dispute.%'))
     ORDER BY (t.issue_type='payment_dispute'),t.created_at,t.id
     LIMIT 1;
  END IF;

  IF v_task IS NOT NULL AND v_event.event_type NOT LIKE 'charge.dispute.%' THEN
    UPDATE public.mission_control_tasks t SET issue_type='payment_event_deferred'
     WHERE t.tenant_id=p_tenant_id AND t.id=v_task AND t.issue_type='payment_dispute';
  END IF;

  IF v_task IS NULL THEN
    INSERT INTO public.mission_control_tasks (
      tenant_id,
      title,
      description,
      status,
      urgency,
      source_module,
      issue_type,
      created_by_kind
    )
    VALUES (
      p_tenant_id,
      CASE WHEN v_event.event_type LIKE 'charge.dispute.%' THEN 'Payment dispute' ELSE 'Refund or dispute waiting for a decision' END,
      CASE WHEN v_event.event_type LIKE 'charge.dispute.%' THEN 'A signed payment dispute awaits reconciliation.' ELSE pg_catalog.format(
        'Stripe event %s (%s, account %s, livemode %s) names PaymentIntent %s, intake %s. Review the signed event while Core checks the payment.',
        v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id, v_event.livemode,
        COALESCE(v_pi, 'none'), COALESCE(v_intake::TEXT, 'unknown')
      ) END,
      'open',
      'high',
      'payments',
      CASE WHEN v_event.event_type LIKE 'charge.dispute.%' THEN 'payment_dispute' ELSE 'payment_event_deferred' END,
      'system'
    )
    RETURNING id INTO v_task;

    IF v_intake IS NOT NULL THEN
      INSERT INTO public.mission_control_task_links (
        tenant_id, task_id, record_type, record_id, relationship, metadata
      )
      VALUES (
        p_tenant_id, v_task, 'donation', v_intake::TEXT, 'payment_event_deferred',
        pg_catalog.jsonb_build_object('payment_object_id', v_pi)
      );
    ELSIF v_pi IS NOT NULL THEN
      -- No live task survived, but the payment may already be parked. Link
      -- this replacement now: the gift can arrive before another final wait.
      INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship,metadata)
      SELECT p_tenant_id,v_task,'payment_event_case',c.id::text,'deferred_payment_unmatched',
             jsonb_build_object('kind','unmatched_payment','payment_object_id',v_pi,'event_id',p_event_id)
        FROM public.payment_event_cases c
        JOIN public.stripe_connect_events a ON a.tenant_id=c.tenant_id AND a.id=c.event_id
       WHERE c.tenant_id=p_tenant_id AND c.kind='unmatched_payment' AND c.payment_object_id=v_pi
         AND c.resolved_at IS NULL AND a.provider_account_id=v_event.provider_account_id AND a.livemode=v_event.livemode
         AND EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=c.tenant_id
           AND l.record_type='payment_event_case' AND l.record_id=c.id::text AND l.relationship='deferred_payment_unmatched')
       FOR NO KEY UPDATE OF c;
      IF FOUND THEN
        UPDATE public.mission_control_tasks t SET issue_type='payment_unmatched',title='Payment unmatched in Core',
          description='New evidence for a parked payment. If taken outside Core, no correction is needed in Core. Investigate any missing Core gift.'
         WHERE t.tenant_id=p_tenant_id AND t.id=v_task;
      END IF;
    END IF;
  END IF;

  INSERT INTO public.mission_control_task_links (
    tenant_id, task_id, record_type, record_id, relationship, metadata
  )
  SELECT
    p_tenant_id, v_task, 'stripe_connect_event', p_event_id::TEXT, 'payment_event_deferred',
    pg_catalog.jsonb_build_object(
      'event_type', v_event.event_type,
      'stripe_event_id', v_event.stripe_event_id,
      'payment_object_id', v_pi
    )
  WHERE NOT EXISTS (
    SELECT 1 FROM public.mission_control_task_links l
     WHERE l.tenant_id=p_tenant_id AND l.task_id=v_task
       AND l.record_type='stripe_connect_event' AND l.record_id=p_event_id::text);

  RETURN v_task;
END $$;

-- Both the last unsuccessful reduction and the first pass after a lost
-- final lease (including old attempt 41 rows) stop here, holding the event.
CREATE OR REPLACE FUNCTION private.stop_deferred_event(p_tenant uuid,p_event uuid,p_missing_payment boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 e public.stripe_connect_events%ROWTYPE;
 pi text; intake uuid; task uuid; previous uuid; parked uuid; result jsonb; awaiting_stage boolean; unmatched boolean;
BEGIN
 SELECT * INTO STRICT e FROM public.stripe_connect_events WHERE tenant_id=p_tenant AND id=p_event;
 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 previous:=(e.processing_outcome->>'task_id')::uuid;
 task:=previous;
 IF pi ~ '^pi_[A-Za-z0-9]+$' THEN
   SELECT d.id INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant
    AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=pi;
 END IF;
 unmatched:=intake IS NULL AND pi ~ '^pi_[A-Za-z0-9]+$' AND NOT (e.processing_outcome ? 'recovery_attempt');
 IF unmatched THEN
   -- Distinct event rows can finish concurrently. Serialize only this payment
   -- and re-read after the lock. Never borrow a comparison or payment case.
   IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
     RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
   END IF;
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
     p_tenant::text||':'||e.provider_account_id||':'||e.livemode::text||':'||pi,2681));
   SELECT d.id INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant
    AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=pi;
   unmatched:=intake IS NULL;
 END IF;
 PERFORM 1 FROM public.mission_control_tasks t
  WHERE t.tenant_id=p_tenant AND t.id=previous AND t.status IN ('open','in_progress')
  FOR NO KEY UPDATE;
 IF NOT FOUND THEN
   -- Retain the staff member's earlier completion as history.
   previous:=private.deferred_payment_task(p_tenant,p_event,intake,pi);
   task:=previous;
 END IF;

 IF unmatched THEN
   SELECT c.id,CASE WHEN t.status IN ('open','in_progress') THEN t.id END INTO parked,task
     FROM public.payment_event_cases c
     JOIN public.stripe_connect_events a ON a.tenant_id=c.tenant_id AND a.id=c.event_id
     JOIN public.mission_control_task_links l ON l.tenant_id=c.tenant_id AND l.record_type='payment_event_case'
      AND l.record_id=c.id::text AND l.relationship='deferred_payment_unmatched'
     JOIN public.mission_control_tasks t ON t.tenant_id=l.tenant_id AND t.id=l.task_id
    WHERE c.tenant_id=p_tenant AND c.kind='unmatched_payment' AND c.payment_object_id=pi
      AND c.resolved_at IS NULL AND a.provider_account_id=e.provider_account_id AND a.livemode=e.livemode
    ORDER BY (t.status IN ('open','in_progress')) DESC,t.created_at,t.id LIMIT 1
    FOR NO KEY UPDATE OF c,t;
   IF parked IS NULL THEN
     INSERT INTO public.payment_event_cases(tenant_id,kind,event_id,payment_object_id)
     VALUES(p_tenant,'unmatched_payment',p_event,pi) RETURNING id INTO parked;
   END IF;
   IF task IS NULL THEN
     -- New evidence needs a live owner even when staff completed the task
     -- after parking. Keep the earlier case and event links as history.
     task:=previous;
     INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship,metadata)
     VALUES(p_tenant,task,'payment_event_case',parked::text,'deferred_payment_unmatched',
            jsonb_build_object('kind','unmatched_payment','payment_object_id',pi,'event_id',p_event));
   ELSIF previous IS DISTINCT FROM task THEN
     -- Earlier releases could open one task per event. Retain their history.
     UPDATE public.mission_control_tasks t SET status='completed',completed_at=clock_timestamp(),
       description='Evidence grouped with the unmatched payment case '||parked::text||'.'
      WHERE t.tenant_id=p_tenant AND t.id=previous AND t.status IN ('open','in_progress');
     INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship)
     VALUES(p_tenant,task,'stripe_connect_event',p_event::text,'payment_event_deferred');
   END IF;
   UPDATE public.mission_control_tasks t SET issue_type='payment_unmatched',title='Payment unmatched in Core',
     description=format('Check payment %s in Stripe. If it was taken outside Core, no correction is needed in Core. If a Core gift is missing, investigate its payment record. Core will check the evidence again when the gift arrives.',pi)
    WHERE t.tenant_id=p_tenant AND t.id=task;
 ELSE
   UPDATE public.mission_control_tasks t SET description='Automatic checks ended. Review the signed payment event and the gift before posting.'
    WHERE t.tenant_id=p_tenant AND t.id=task;
 END IF;
 awaiting_stage:=coalesce(p_missing_payment AND pi ~ '^pi_[A-Za-z0-9]+$'
    AND NOT (e.processing_outcome ? 'recovery_attempt'),false);
 -- A terminal refund waiting only for the payment has not entered financial
 -- review. Keep it deferred (the posting barrier) without reserving its
 -- face value as reviewed cash. Pending and aggregate evidence can still
 -- reserve money, even before the ledger has seen the individual refunds.
 result:=jsonb_build_object('outcome',CASE WHEN awaiting_stage AND e.processing_outcome->>'donation_id' IS NOT NULL
     AND e.event_type IN ('refund.created','refund.updated','refund.failed','charge.refund.updated')
     AND e.raw_payload#>>'{data,object,object}'='refund'
     AND e.raw_payload#>>'{data,object,status}' IN ('succeeded','failed','canceled')
     AND NOT (e.processing_outcome ? 'unidentified_refund')
     THEN 'awaiting_stage' ELSE 'needs_review' END,
   'reason',CASE WHEN parked IS NOT NULL THEN 'unmatched_payment' ELSE 'attempts_exhausted' END,
   'task_id',task,'awaiting_stage',awaiting_stage);
 IF parked IS NOT NULL THEN result:=result||jsonb_build_object('case_id',parked); END IF;
 UPDATE public.stripe_connect_events s SET processing_outcome=s.processing_outcome||result,
   next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
 WHERE s.tenant_id=p_tenant AND s.id=p_event;
 RETURN result;
END $$;

-- The caller has entered the event's tenant. Never extend a live lease or
-- recycle a generation. A newly staged payment earns exactly one recovery
-- attempt, not another polling window, even if that attempt's lease is lost.
CREATE OR REPLACE FUNCTION private.claim_deferred_event(p_tenant uuid,p_event uuid,p_kind text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 e public.stripe_connect_events%ROWTYPE;
 pi text; intake uuid; stage uuid; staged_at timestamptz; task uuid;
 recovery boolean; winning integer; details jsonb;
 missing boolean; claimed_at timestamptz;
 terminal constant jsonb:='{"claimed":false,"terminal":true}';
BEGIN
 SELECT * INTO e FROM public.stripe_connect_events WHERE tenant_id=p_tenant AND id=p_event FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION '% event unavailable',initcap(p_kind) USING ERRCODE='42501'; END IF;
 IF e.processing_status<>'deferred' OR NOT (
    (p_kind='refund' AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%'))
    OR (p_kind='dispute' AND e.event_type LIKE 'charge.dispute.%')) THEN RETURN terminal; END IF;
 details:=e.processing_outcome;
 recovery:=coalesce(details->>'outcome' IN ('needs_review','awaiting_stage'),false);
 IF recovery AND (details->>'awaiting_stage' IS DISTINCT FROM 'true' OR details ? 'recovery_attempt') THEN
   RETURN terminal;
 END IF;
 IF NOT recovery AND details ? (p_kind||'_attempt') AND e.next_attempt_at>clock_timestamp() THEN
   RETURN jsonb_build_object('claimed',false,'terminal',false);
 END IF;

 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF recovery OR details->>'donation_id' IS NULL OR e.process_attempts>=e.max_attempts-1 THEN
   SELECT d.id INTO intake FROM public.donations d
    WHERE d.tenant_id=p_tenant AND d.provider_account_ref=e.provider_account_id
     AND d.livemode=e.livemode AND d.stripe_payment_intent_id=pi
    FOR NO KEY UPDATE OF d;
   -- A settlement may have committed while the donation lock was pending.
   -- A new statement sees its stage under READ COMMITTED.
   IF intake IS NOT NULL THEN
     SELECT s.id,s.created_at INTO stage,staged_at FROM public.staged_gifts s
      WHERE s.tenant_id=p_tenant AND s.donation_id=intake;
   END IF;
 END IF;
 IF recovery AND stage IS NULL THEN RETURN terminal; END IF;
 IF NOT recovery AND e.process_attempts>=e.max_attempts THEN
   missing:=stage IS NULL OR details->>'outcome'='waiting_for_evidence';
   IF stage IS NOT NULL AND details->>'outcome'=p_kind||'_claimed'
      AND details->(p_kind||'_attempt')=to_jsonb(e.process_attempts) THEN
     IF details ? 'stage_missing_at_claim' THEN
       missing:=details->'stage_missing_at_claim'='true'::jsonb;
     ELSE
       -- Old claims had no stage flag. Both timestamps predate commit.
       -- Deferral and payment processing serialized on the account, but
       -- the old claim did not. A creator recorded after deferral could
       -- still be uncommitted at the claim. Allow one fenced recovery in
       -- that ambiguous final generation, never for a duplicate success.
       claimed_at:=e.next_attempt_at-interval '120 seconds';
       missing:=staged_at>claimed_at OR EXISTS (
         SELECT 1 FROM public.payment_observations o
         JOIN public.stripe_connect_events payment ON payment.tenant_id=o.tenant_id AND payment.id=o.event_id
          WHERE o.tenant_id=p_tenant AND o.donation_id=intake AND o.effect_kind='succeeded'
            AND payment.processing_status='processed'
            AND payment.processing_outcome->>'staged_gift_id'=stage::text
            AND (payment.processed_at>claimed_at
              OR (e.process_attempts=e.max_attempts AND payment.processed_at>e.processed_at))
       );
     END IF;
   END IF;
   RETURN terminal||private.stop_deferred_event(p_tenant,p_event,missing);
 END IF;
 winning:=e.process_attempts+1;

 IF intake IS NOT NULL AND details->>'donation_id' IS NULL THEN
   task:=private.deferred_payment_task(p_tenant,p_event,intake,pi);
   details:=details||jsonb_build_object('task_id',task,'donation_id',intake);
 END IF;
 IF recovery THEN
   details:=details||jsonb_build_object('recovery_attempt',winning,'awaiting_stage',false,'original_max_attempts',e.max_attempts);
 ELSIF winning=e.max_attempts THEN
   -- Expiry sees the current stage, which may have arrived during the lease.
   details:=details||jsonb_build_object('stage_missing_at_claim',stage IS NULL);
 END IF;
 UPDATE public.stripe_connect_events SET process_attempts=winning,max_attempts=CASE WHEN recovery THEN winning ELSE max_attempts END,
   next_attempt_at=clock_timestamp()+interval '120 seconds',
   processing_outcome=details||jsonb_build_object('outcome',p_kind||'_claimed',p_kind||'_attempt',winning)
 WHERE tenant_id=p_tenant AND id=p_event;
 RETURN jsonb_build_object('claimed',true,'attempt',winning);
END $$;

REVOKE ALL ON FUNCTION private.deferred_payment_task(uuid,uuid,uuid,text),
 private.stop_deferred_event(uuid,uuid,boolean), private.claim_deferred_event(uuid,uuid,text)
 FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.deferred_payment_task(uuid,uuid,uuid,text),
 private.stop_deferred_event(uuid,uuid,boolean), private.claim_deferred_event(uuid,uuid,text)
 TO tenant_guard;

-- Keep both existing per-kind limits, ordering, rollback privilege gates and
-- all unrelated work unchanged. Late evidence is found on a later snapshot,
-- including a payment that commits concurrently with the final reduction.
DO $patch$
DECLARE
 definition text:=pg_get_functiondef('public.money_due_work(integer)'::regprocedure);
 old_text constant text:=$old$((e.processing_outcome ->> 'outcome'::text) IS DISTINCT FROM 'needs_review'::text)$old$;
 new_text constant text:=$new$(coalesce(e.processing_outcome->>'outcome','') NOT IN ('needs_review','awaiting_stage')
   OR (e.processing_outcome->>'awaiting_stage'='true' AND NOT (e.processing_outcome ? 'recovery_attempt')
    AND EXISTS (SELECT 1 FROM public.donations anchor JOIN public.staged_gifts stage
       ON stage.tenant_id=anchor.tenant_id AND stage.donation_id=anchor.id
      WHERE anchor.tenant_id=e.tenant_id AND anchor.provider_account_ref=e.provider_account_id
       AND anchor.livemode=e.livemode AND anchor.stripe_payment_intent_id=e.raw_payload#>>'{data,object,payment_intent}')))$new$;
BEGIN
 IF (length(definition)-length(replace(definition,old_text,'')))<>2*length(old_text) THEN
   RAISE EXCEPTION 'Unexpected deferred scans in public.money_due_work';
 END IF;
 EXECUTE replace(replace(definition,old_text,new_text),'LANGUAGE sql','LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER');
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.defer_payment_event(p_tenant_id uuid, p_event_id uuid, p_attempt integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_event RECORD;
  v_account RECORD;
  v_pi TEXT;
  v_intake UUID;
  v_task UUID;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Deferring an event runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.event_type, e.livemode, e.provider_account_id, e.stripe_event_id,
         e.processing_status, e.process_attempts, e.lease_expires_at, e.raw_payload
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: provider event not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  SELECT a.id, a.sync_lease_event_id
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.provider_account_id = v_event.provider_account_id
     AND a.livemode = v_event.livemode
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account anchor not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (v_event.processing_status = 'processing' AND v_event.process_attempts = p_attempt) IS NOT TRUE THEN
    RAISE EXCEPTION 'event_not_claimed'
      USING ERRCODE = '55000',
            DETAIL = 'Only the attempt that claimed the event may defer it.';
  END IF;

  IF (v_event.lease_expires_at > pg_catalog.clock_timestamp()
      AND v_account.sync_lease_event_id = p_event_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost'
      USING ERRCODE = '55000',
            DETAIL = 'The attempt''s event lease ran out or the account''s sync lease names another event.';
  END IF;

  IF (v_event.event_type LIKE 'charge.refund%'
      OR v_event.event_type LIKE 'refund.%'
      OR v_event.event_type LIKE 'charge.dispute.%') IS NOT TRUE THEN
    RAISE EXCEPTION 'not_a_deferred_event'
      USING ERRCODE = '22023',
            DETAIL = 'Only a connected refund or dispute is deferred to WP8c.';
  END IF;

  v_pi := v_event.raw_payload -> 'data' -> 'object' ->> 'payment_intent';
  IF (v_pi ~ '^pi_[A-Za-z0-9]+$') IS NOT TRUE THEN
    v_pi := NULL;
  END IF;

  IF v_pi IS NOT NULL THEN
    SELECT d.id
      INTO v_intake
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.provider_account_ref = v_event.provider_account_id
       AND d.livemode = v_event.livemode
       AND d.stripe_payment_intent_id = v_pi
       FOR NO KEY UPDATE;
  END IF;

  IF v_intake IS NULL AND v_pi IS NOT NULL THEN
    -- The account lock alone does not serialize a replacement created by
    -- an exhausted retry. Use the same payment key as stop_deferred_event.
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
      p_tenant_id::text||':'||v_event.provider_account_id||':'||v_event.livemode::text||':'||v_pi,2681));
  END IF;
  -- The payment or donation lock can outlast the event lease. The event
  -- and account rows are still locked, but the original deadline stands.
  v_now := pg_catalog.clock_timestamp();
  IF v_event.lease_expires_at <= v_now THEN
    RAISE EXCEPTION 'lease_lost' USING ERRCODE = '55000';
  END IF;
  v_task := private.deferred_payment_task(p_tenant_id,p_event_id,v_intake,v_pi);

  UPDATE public.stripe_connect_events
     SET processing_status = 'deferred',
         processed_at = v_now,
         lease_expires_at = NULL,
         processing_outcome = pg_catalog.jsonb_build_object(
           'outcome', 'deferred_to_wp8c',
           'attempt', p_attempt,
           'donation_id', v_intake,
           'task_id', v_task,
           'payment_object_id', v_pi
         ),
         updated_at = v_now
   WHERE id = p_event_id;

  UPDATE public.payment_provider_accounts
     SET sync_lease_event_id = NULL,
         sync_lease_expires_at = NULL,
         updated_at = v_now
   WHERE id = v_account.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'deferred',
    'event_id', p_event_id,
    'donation_id', v_intake,
    'task_id', v_task,
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.claim_deferred_refund(p_tenant_id uuid,p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 RETURN private.claim_deferred_event(p_tenant_id,p_event_id,'refund');
END $$;

CREATE OR REPLACE FUNCTION tenant_guard.claim_deferred_dispute(p_tenant_id uuid,p_event_id uuid)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 RETURN private.claim_deferred_event(p_tenant_id,p_event_id,'dispute');
END $$;

-- Modify only the wait exits and task handling of the live WP8c bodies. Fail
-- closed on drift instead of restoring any superseded accounting decisions.
DO $patch$
DECLARE
 definition text:=pg_get_functiondef('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)'::regprocedure);
 refund_intake constant text:=$intake$ELSIF intake IS NULL THEN wait_again:=true;
 ELSE$intake$;
 refund_decision constant text:=$out$processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('outcome',CASE WHEN review$out$;
 credit constant text:=$credit$ELSIF result='reinstated' THEN observed:=observed-(item->>'amount')::bigint;$credit$;
 failed_guard constant text:=$guard$f.state='failed' AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g$guard$;
 dispute_guard constant text:=$guard$f.state='failed' AND gift IS NULL$guard$;
 -- Either reducer can settle the last event. Only a recovered first failure
 -- has no debit to reinstate. Prior history, listed refunds and staff attempts
 -- still need review. Keep the pending and unposted checks in both bodies.
 failure_check constant text:=$guard$ AND NOT EXISTS (
         SELECT 1 FROM public.stripe_connect_events failure
         JOIN public.donations d ON d.tenant_id=failure.tenant_id AND d.id=f.donation_id
          WHERE failure.tenant_id=f.tenant_id AND failure.id=f.first_event_id AND failure.id=f.last_event_id
            AND failure.processing_status='processed' AND failure.processing_outcome ? 'recovery_attempt'
            AND failure.raw_payload#>>'{data,object,status}' IN ('failed','canceled')
            AND failure.raw_payload#>>'{data,object,id}'=f.refund_id
            AND NOT coalesce(f.refund_id=ANY(d.stripe_refund_ids),false)
            AND NOT EXISTS (SELECT 1 FROM public.contribution_refund_attempts a
              WHERE a.tenant_id=f.tenant_id AND a.donation_id=f.donation_id AND a.provider_reference_id=f.refund_id)
       )$guard$;
 intake_lock constant text:=$lock$IF NOT FOUND THEN RAISE EXCEPTION 'Payment anchor changed' USING ERRCODE='40001'; END IF;$lock$;
 dispute_outcome constant text:=$out$processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('outcome',decision)$out$;
 dispute_exit constant text:=$old$ RETURN pg_catalog.jsonb_build_object('outcome',decision);$old$;
 old_text constant text:=$old$ RETURN pg_catalog.jsonb_build_object('outcome',CASE WHEN review THEN 'needs_review' WHEN wait_again THEN 'waiting_for_evidence' WHEN awaiting_post THEN 'awaiting_staff_posting' ELSE 'applied' END);$old$;
 new_text constant text:=$new$ IF wait_again AND NOT review AND e.process_attempts>=e.max_attempts THEN
   -- The initial stage read precedes the receipt and intake locks.
   -- Check again after the wait without changing receipt lock order.
   RETURN private.stop_deferred_event(p_tenant_id,p_event_id,intake IS NULL OR NOT EXISTS (
     SELECT 1 FROM public.staged_gifts current_stage
      WHERE current_stage.tenant_id=p_tenant_id AND current_stage.donation_id=intake
   ));
 END IF;
 IF partial AND reinstated_cents>0 THEN
   UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
     'Confirmed refunds of %s minor units and reinstated %s minor units after refund failure. Review the gift balance and posting status.',
     observed+reinstated_cents,reinstated_cents)
    WHERE t.tenant_id=p_tenant_id AND t.id=task;
 ELSIF observed<>0 AND NOT awaiting_post THEN
   UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
     CASE WHEN observed<0 THEN 'Reinstated %s minor units after refund failure. Review the gift balance.'
          ELSE 'Confirmed refund of %s minor units. Review the gift balance and posting status.' END,
     abs(observed))
    WHERE t.tenant_id=p_tenant_id AND t.id=task;
 END IF;
$new$;
BEGIN
 IF strpos(definition,old_text)=0 OR strpos(definition,'s.processing_status,s.process_attempts,s.processing_outcome')=0
    OR strpos(definition,refund_intake)=0 OR strpos(definition,refund_decision)=0
    OR strpos(definition,credit)=0 OR strpos(definition,'observed bigint;')=0 OR strpos(definition,'observed:=0;')=0
    OR strpos(definition,failed_guard)=0 OR strpos(definition,'Review and post the remaining gift.')=0 THEN
   RAISE EXCEPTION 'Unexpected deferred refund reducer';
 END IF;
 definition:=replace(definition,'s.processing_status,s.process_attempts,s.processing_outcome',
   's.processing_status,s.process_attempts,s.max_attempts,s.processing_outcome');
 -- A gift can become visible after the claim. Reuse the locked intake
 -- and the same attachment rules as the dispute reducer.
 definition:=replace(definition,refund_intake,refund_intake||$attach$
   IF e.processing_outcome->>'donation_id' IS NULL THEN
     task:=private.deferred_payment_task(p_tenant_id,p_event_id,intake,pi);
     UPDATE public.stripe_connect_events s
        SET processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('task_id',task,'donation_id',intake)
      WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
   END IF;$attach$);
 -- The money observation remains net. Describe both directions on a mixed
 -- charge, including when they cancel to zero.
 definition:=replace(definition,'observed bigint;','observed bigint; reinstated_cents bigint; reinstated_ids text[];');
 definition:=replace(definition,'observed:=0;','observed:=0; reinstated_cents:=0;');
 definition:=replace(definition,credit,credit||$gross$
       reinstated_cents:=reinstated_cents+(item->>'amount')::bigint;
       reinstated_ids:=array_append(reinstated_ids,item->>'id');$gross$);
 -- Charge totals can cancel to zero. Preserve the accepted credits by
 -- refund ID, including confirmations made after an earlier pending event.
 definition:=replace(definition,refund_decision,$credit$processing_outcome=s.processing_outcome||
     CASE WHEN e.event_type='charge.refunded'
       THEN jsonb_build_object('reinstated_refund_ids',
         coalesce(s.processing_outcome->'reinstated_refund_ids','[]'::jsonb)||
         coalesce(to_jsonb(reinstated_ids),'[]'::jsonb))
       ELSE '{}'::jsonb END||pg_catalog.jsonb_build_object('outcome',CASE WHEN review$credit$);
 definition:=replace(definition,'Review and post the remaining gift.','Review the remaining gift and its posting status.');
 definition:=replace(definition,failed_guard,$guard$f.state='failed'$guard$||failure_check||
   $guard$ AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g$guard$);
 definition:=replace(definition,old_text,new_text||old_text);
 EXECUTE replace(definition,'LANGUAGE plpgsql','LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE');

 definition:=pg_get_functiondef('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure);
 IF strpos(definition,dispute_exit)=0 OR strpos(definition,'s.process_attempts,s.processing_outcome,s.next_attempt_at')=0
    OR strpos(definition,dispute_guard)=0 OR strpos(definition,intake_lock)=0
    OR strpos(definition,dispute_outcome)=0
    OR strpos(definition,'prior.id=reviewed.event_id AND reviewed.dispute_id=c.dispute_id')=0 THEN
   RAISE EXCEPTION 'Unexpected deferred dispute reducer';
 END IF;
 definition:=replace(definition,'s.process_attempts,s.processing_outcome,s.next_attempt_at',
   's.process_attempts,s.max_attempts,s.processing_outcome,s.next_attempt_at');
 definition:=replace(definition,dispute_guard,dispute_guard||failure_check);
 -- Claim and reduction commit separately. If the intake appeared between
 -- them, save the task on the locked event before writing gift_disputes.
 -- Its trigger reads the current event owner. A shared refund task may
 -- already be in review and receive no further task update.
 definition:=replace(definition,intake_lock,intake_lock||$attach$
     IF e.processing_outcome->>'donation_id' IS NULL THEN
       task:=private.deferred_payment_task(p_tenant_id,p_event_id,intake.id,obj->>'payment_intent');
       UPDATE public.stripe_connect_events s
          SET processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('task_id',task,'donation_id',intake.id)
        WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
     END IF;$attach$);
 -- A newer win can make an older loss a no-op. The parked observation must
 -- still traverse the match claim to close its case and attach its task.
 definition:=replace(definition,'prior.id=reviewed.event_id AND reviewed.dispute_id=c.dispute_id',
   $wait$prior.id=reviewed.event_id AND reviewed.dispute_id=c.dispute_id
       AND prior.processing_outcome->>'awaiting_stage' IS DISTINCT FROM 'true'$wait$);
 definition:=replace(definition,dispute_exit,$new$ IF decision='waiting_for_evidence' AND e.process_attempts>=e.max_attempts THEN
   RETURN private.stop_deferred_event(p_tenant_id,p_event_id,true);
 END IF;
$new$||dispute_exit);
 EXECUTE replace(definition,'LANGUAGE plpgsql','LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE');
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
NOTIFY pgrst,'reload schema';
COMMIT;
