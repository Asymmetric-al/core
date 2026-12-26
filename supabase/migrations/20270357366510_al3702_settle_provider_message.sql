-- EXPAND-EXCEPTION: The revoke removes only the temporary schema CREATE grant made in this transaction to replace a function as its owner. Runtime privileges are unchanged.
-- LOCK-REVIEWED: issue=AL-3702 The DO block replaces functions, one of which now also reads public.donations. The block itself reads and locks no table.
-- AL-3702. A person settles a refund or dispute message of the payment provider that
-- Giving could not record.
--
-- Such a message ends as deferred with needs_review or awaiting_stage. Nobody could act on
-- it: the gift could not post, the organization could not be closed, and the opening of
-- Core's own books waited for it. The list of parked payments now shows it, and
-- tenant_guard.resolve_parked_provider_work takes two decisions on it:
--   retry    gives it back to Giving's own work. With "identify" the person first says that
--            it is the refund the gift already shows without the provider's ID.
--   abandon  ends it without a change to the gift, only where the database finds in its own
--            rows that the message can't hide money: Core holds the same or something later,
--            the payment never belonged to Core, or the message says that no money moved
--            and Giving can't record that itself.
--
-- A settled message stays checked against what comes later, so that Core ends where it
-- would have ended without the decision:
--   A payment gets its gift after all. private.return_settled_messages gives the messages
--   settled as "outside Core" back to Giving in the same transaction, in the state in which
--   Giving had left them, and reopens their case. Giving's own work then takes them up as
--   it takes up any message that waited for its payment.
--   An older message about the same refund or dispute arrives. private.settled_final_message
--   finds the settled one, and private.check_settled_message, which Giving's work asks first, ends the older one without a
--   change, or puts it on the list when it speaks of other refunds as well.
--
-- Names of a payment. private.payment_known_to_core reads those marked "in". Begin list
--   in  public.donations.stripe_payment_intent_id: a gift of either format
--   in  public.donations.stripe_charge_id: an earlier gift may be known by its charge only
--   in  public.staged_gifts.stripe_payment_intent_id: a gift under review
--   in  public.staged_gifts.stripe_charge_id: an earlier gift under review
--   in  public.pledge_charge_attempts.stripe_payment_intent_id: an earlier monthly payment
--   in  public.payment_observations.payment_object_id: a payment Giving recorded
--   in  public.gift_disputes.payment_intent_id: a dispute on a gift
--   in  private.legacy_refund_effects.payment_intent: a refund of an earlier gift
--   in  public.donation_saga_outbox.stripe_payment_intent_id: a payment Core asked for
--   in  public.donation_saga_outbox.provider_object_id: a payment Core asked for
--   in  public.donation_saga_outbox.request_params: a payment Core refunded or canceled
--   in  public.parked_provider_resolutions.payment_object_id: only when a person adopted it
--   in  public.payment_event_cases.payment_object_id: only when the case has a gift, or says more than that Core knows no gift
--   in  public.stripe_connect_events.raw_payload: a payment with Core's mark, or a monthly one that still waits
--   in  public.stripe_raw_events.payment_intent_id: the earlier record of messages
--   in  public.stripe_raw_events.charge_id: the earlier record of messages
--   in  private.ended_payment_handoffs.payment_intent: unless it repeats a case without a gift
--   out public.stripe_raw_events.raw_payload: its two columns above name the payment
--   out public.payment_event_cases.provider_object: repeats the payment of its own row
--   out public.contribution_refund_attempts.provider_reference_id: names a refund, on a gift that names the payment
--   out private.provider_comparison_seen.payment_intent: every payment on the account, also those from outside Core
--   out private.listed_payment_invoices.payment_intent: listed payments Core has no gift for, also those from outside Core
--   out private.settlement_components.payment_intent_id: the account's statement; a payment in it doesn't mean that Core recorded the gift, and it may be from outside Core
-- End list
--
-- private.stopped_provider_message decides both what the list shows and what the command
-- accepts, so they can't differ. It runs as its owner because tenant_guard doesn't see
-- gifts in the older format, and a payment of such a gift must not pass as one from
-- outside Core. It checks the entered organization itself.
--
-- While a message is tried again its amount stays reserved ("review_retry"), as it was
-- before the decision. Nothing here calls the payment provider.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE FUNCTION, because the function exists, and changes nothing. The check is
-- true only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.stopped_provider_message(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Version: 20270357366510.
--
-- Grants: docs/security/function-execute-grants/al-3702-settle-provider-message.md.
-- Down: rollback_20270357366510_al3702_settle_provider_message.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Whether Giving has given up on a refund or dispute message. One that waits for its gift
-- is taken up again by money_due_work as soon as the payment is recorded.
CREATE FUNCTION private.provider_message_stopped(e public.stripe_connect_events)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
   AND (e.processing_status='dead_letter' OR (e.processing_status='deferred'
     AND coalesce(e.processing_outcome->>'outcome' IN ('needs_review','awaiting_stage'),false)
     AND NOT (e.processing_outcome->>'awaiting_stage' IS NOT DISTINCT FROM 'true'
       AND NOT e.processing_outcome ? 'recovery_attempt'
       AND EXISTS (SELECT 1 FROM public.donations d
         JOIN public.staged_gifts s ON s.tenant_id=d.tenant_id AND s.donation_id=d.id
         WHERE d.tenant_id=e.tenant_id AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode
           AND d.stripe_payment_intent_id=e.raw_payload#>>'{data,object,payment_intent}'
           AND d.intake_format='line_based'))))
$$;

-- The deferred ones of an organization, newest first. The dead-lettered ones are listed already.
CREATE FUNCTION private.stopped_provider_messages(p_tenant_id uuid, p_before timestamptz, p_before_id uuid, p_limit integer)
RETURNS TABLE (event_id uuid, received_at timestamptz)
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT e.id,e.received_at FROM public.stripe_connect_events e
  WHERE e.tenant_id=p_tenant_id AND e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
    AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
    AND private.provider_message_stopped(e)
    AND (e.received_at,e.id)<(coalesce(p_before,'infinity'::timestamptz),coalesce(p_before_id,'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
  ORDER BY e.received_at DESC,e.id DESC LIMIT p_limit
$$;

-- What stops one refund of a message, in the order in which Giving checks it.
-- 'already_recorded' means Core holds it in the same or a later state.
CREATE FUNCTION private.refund_message_cause(e public.stripe_connect_events, p_donation uuid, p_item jsonb)
RETURNS text
LANGUAGE plpgsql STABLE SET search_path = ''
AS $$
DECLARE
 d record; r private.gift_refunds%ROWTYPE; told text:=p_item->>'status'; refund text:=p_item->>'id'; v_amount bigint;
 last_told timestamptz; gift uuid; stage uuid; asked bigint; cash record; listed boolean;
BEGIN
 SELECT v.id,v.currency,v.amount,v.intake_format,v.stripe_refund_ids INTO d
   FROM public.donations v WHERE v.tenant_id=e.tenant_id AND v.id=p_donation;
 IF NOT FOUND THEN RETURN 'no_gift'; END IF;
 v_amount:=(p_item->>'amount')::bigint;
 IF EXISTS (SELECT 1 FROM private.legacy_refund_effects f WHERE f.tenant_id=e.tenant_id AND f.donation_id=p_donation AND f.refund_id=refund) THEN
   RETURN CASE WHEN told='succeeded' AND EXISTS (SELECT 1 FROM private.legacy_refund_effects f
       WHERE f.tenant_id=e.tenant_id AND f.donation_id=p_donation AND f.refund_id=refund AND f.account=e.provider_account_id
         AND f.livemode=e.livemode AND f.currency=p_item->>'currency' AND f.amount=v_amount)
     THEN 'already_recorded' ELSE 'earlier_refund' END;
 END IF;
 SELECT f.* INTO r FROM private.gift_refunds f WHERE f.tenant_id=e.tenant_id AND f.account=e.provider_account_id
   AND f.livemode=e.livemode AND f.refund_id=refund;
 IF FOUND THEN
   IF r.donation_id<>p_donation OR r.amount IS DISTINCT FROM v_amount OR r.currency<>p_item->>'currency' THEN RETURN 'refund_differs'; END IF;
   SELECT l.event_created_at INTO last_told FROM public.stripe_connect_events l WHERE l.tenant_id=r.tenant_id AND l.id=r.last_event_id;
   IF (CASE told WHEN 'succeeded' THEN r.state='confirmed' OR (r.state='failed' AND coalesce(last_told>=e.event_created_at,false))
       WHEN 'failed' THEN r.state='failed' WHEN 'canceled' THEN r.state='failed'
       ELSE r.state<>'pending' OR coalesce(last_told>=e.event_created_at,false) END) THEN RETURN 'already_recorded'; END IF;
 END IF;
 IF told NOT IN ('failed','canceled') AND private.settled_final_message(e.tenant_id,e.provider_account_id,e.livemode,refund,e.event_created_at) IS NOT NULL THEN
   RETURN 'settled_otherwise';
 END IF;
 IF p_item->>'currency'<>d.currency THEN RETURN 'other_currency'; END IF;
 IF d.intake_format<>'line_based' THEN RETURN 'earlier_gift'; END IF;
 SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=e.tenant_id AND s.donation_id=p_donation;
 IF NOT FOUND THEN RETURN 'payment_not_recorded'; END IF;
 IF p_item->'metadata' ? 'asym_operation' AND NOT EXISTS (SELECT 1 FROM private.posted_refund_reservations v
     JOIN public.donation_saga_outbox o ON o.tenant_id=v.tenant_id AND o.id=v.operation_id
     WHERE v.tenant_id=e.tenant_id AND v.donation_id=p_donation AND v.operation_id::text=p_item#>>'{metadata,asym_operation}'
       AND o.first_sent_at IS NOT NULL AND v.amount=v_amount AND o.currency=p_item->>'currency'
       AND (v.refund_id IS NULL OR v.refund_id=refund) AND p_item#>>'{metadata,asym_intake}'=p_donation::text) THEN RETURN 'request_unknown'; END IF;
 SELECT g.id INTO gift FROM public.posted_gifts g WHERE g.tenant_id=e.tenant_id AND g.donation_id=p_donation;
 IF EXISTS (SELECT 1 FROM public.contribution_refund_attempts a WHERE a.tenant_id=e.tenant_id AND a.donation_id=p_donation
     AND a.state='claimed' AND a.provider_reference_id IS NULL) THEN RETURN 'refund_in_flight'; END IF;
 listed:=coalesce(refund=ANY(d.stripe_refund_ids),false);
 IF gift IS NULL THEN
   SELECT max(a.requested_amount) INTO asked FROM public.contribution_refund_attempts a
    WHERE a.tenant_id=e.tenant_id AND a.donation_id=p_donation AND a.provider_reference_id=refund
      AND a.state='finalized' AND a.provider_outcome->>'status' IN ('succeeded','local_update_failed');
   IF asked<>v_amount THEN RETURN 'answer_differs'; END IF;
   SELECT * INTO STRICT cash FROM private.unposted_refund_cash(e.tenant_id,p_donation,NULL,NULL);
   IF cash.unidentified>0 AND NOT listed AND r.refund_id IS NULL AND told IN ('pending','requires_action','succeeded') THEN
     RETURN 'refund_unidentified';
   END IF;
 END IF;
 IF told IN ('pending','requires_action','succeeded') AND NOT listed
    AND v_amount>private.available_dispute_cents(e.tenant_id,p_donation,NULL,refund,NULL) THEN RETURN 'above_balance'; END IF;
 IF gift IS NOT NULL AND told='succeeded' THEN
   BEGIN
     PERFORM a.line_id FROM private.refund_allocations(e.tenant_id,gift,v_amount,r.named_lines) a;
   EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation OR numeric_value_out_of_range THEN
     RETURN 'lines_changed';
   END;
 END IF;
 RETURN 'ready';
END $$;

-- Whether a payment ever had to do with Core: a gift of either format, a payment Core asked
-- for or recorded, or a monthly payment whose message still waits for a person.
CREATE FUNCTION private.payment_known_to_core(p_tenant_id uuid, p_account text, p_livemode boolean, p_payment text, p_charge text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT EXISTS (SELECT 1 FROM public.donations v WHERE v.tenant_id=p_tenant_id
    AND (v.stripe_payment_intent_id=p_payment OR v.stripe_charge_id=p_charge))
  OR EXISTS (SELECT 1 FROM public.staged_gifts v WHERE v.tenant_id=p_tenant_id
    AND (v.stripe_payment_intent_id=p_payment OR v.stripe_charge_id=p_charge))
  OR EXISTS (SELECT 1 FROM public.stripe_raw_events v WHERE (v.tenant_id=p_tenant_id OR v.tenant_id IS NULL)
    AND (v.payment_intent_id=p_payment OR v.charge_id=p_charge))
  OR EXISTS (SELECT 1 FROM public.payment_event_cases v WHERE v.tenant_id=p_tenant_id AND v.payment_object_id=p_payment
    AND (v.donation_id IS NOT NULL OR v.kind NOT IN
      ('unmatched_payment','effect_missing_in_core','refund_missing_in_core','dispute_missing_in_core')))
  OR EXISTS (SELECT 1 FROM private.ended_payment_handoffs v WHERE v.tenant_id=p_tenant_id AND v.payment_intent=p_payment
    AND NOT EXISTS (SELECT 1 FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id
      AND c.payment_object_id=p_payment AND c.donation_id IS NULL AND c.kind='unmatched_payment'))
  OR EXISTS (SELECT 1 FROM public.pledge_charge_attempts v WHERE v.tenant_id=p_tenant_id AND v.stripe_payment_intent_id=p_payment)
  OR EXISTS (SELECT 1 FROM public.payment_observations v WHERE v.tenant_id=p_tenant_id AND v.payment_object_id=p_payment)
  OR EXISTS (SELECT 1 FROM public.gift_disputes v WHERE v.tenant_id=p_tenant_id AND v.payment_intent_id=p_payment)
  OR EXISTS (SELECT 1 FROM private.legacy_refund_effects v WHERE v.tenant_id=p_tenant_id AND v.payment_intent=p_payment)
  OR EXISTS (SELECT 1 FROM public.parked_provider_resolutions v WHERE v.tenant_id=p_tenant_id
    AND v.payment_object_id=p_payment AND v.outcome='adopted')
  OR EXISTS (SELECT 1 FROM public.donation_saga_outbox v WHERE v.tenant_id=p_tenant_id
    AND (v.provider_object_id=p_payment OR v.stripe_payment_intent_id=p_payment OR v.request_params->>'payment_intent'=p_payment))
  OR EXISTS (SELECT 1 FROM public.stripe_connect_events v WHERE v.tenant_id=p_tenant_id AND v.provider_account_id=p_account
    AND v.livemode=p_livemode AND v.event_type IN ('payment_intent.succeeded','payment_intent.canceled')
    AND v.raw_payload#>>'{data,object,id}'=p_payment
    AND (v.raw_payload#>'{data,object,metadata}' ? 'asym_operation' OR v.raw_payload#>'{data,object,metadata}' ? 'asym_intake'))
  OR EXISTS (SELECT 1 FROM public.stripe_connect_events v WHERE v.tenant_id=p_tenant_id
    AND v.processing_status IN ('received','processing','failed','dead_letter')
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
  OR EXISTS (SELECT 1 FROM public.recurring_invoice_cases c
    JOIN public.stripe_connect_events v ON v.tenant_id=c.tenant_id AND v.id=c.event_id
    WHERE c.tenant_id=p_tenant_id AND strpos(v.raw_payload::text,p_payment)>0)
$$;

-- The settled message that already told how one refund or dispute ended without money
-- leaving. An older message about it can't change that end, whatever its amount.
CREATE FUNCTION private.settled_final_message(p_tenant_id uuid, p_account text, p_livemode boolean, p_reference text, p_told_at timestamptz)
RETURNS uuid
LANGUAGE sql STABLE SET search_path = ''
AS $$
 SELECT v.id FROM public.parked_provider_resolutions r
  JOIN public.stripe_connect_events v ON v.tenant_id=r.tenant_id AND v.id=r.item_id
  WHERE r.tenant_id=p_tenant_id AND r.item_kind='event' AND r.outcome='abandoned'
    AND r.provider_account_ref=p_account AND r.livemode=p_livemode
    AND v.processing_status='ignored' AND v.processing_outcome->>'settled_as'='no_money_moved'
    AND v.raw_payload#>>'{data,object,id}'=p_reference AND v.event_created_at>=p_told_at
  ORDER BY v.event_created_at DESC,v.id LIMIT 1
$$;

-- Ends the tasks of a message once nothing on them is left to do.
CREATE FUNCTION private.finish_message_tasks(p_tenant_id uuid, p_event_id uuid, p_donation_id uuid, p_description text)
RETURNS void
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE v_task record;
BEGIN
 FOR v_task IN SELECT t.id FROM public.mission_control_tasks t WHERE t.tenant_id=p_tenant_id AND t.status IN ('open','in_progress')
     AND EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=t.tenant_id AND l.task_id=t.id
       AND l.record_type='stripe_connect_event' AND l.record_id=p_event_id::text) ORDER BY t.id FOR NO KEY UPDATE OF t LOOP
   CONTINUE WHEN EXISTS (SELECT 1 FROM public.mission_control_task_links l
     JOIN public.stripe_connect_events v ON v.tenant_id=l.tenant_id AND v.id::text=l.record_id
     WHERE l.tenant_id=p_tenant_id AND l.task_id=v_task.id AND l.record_type='stripe_connect_event'
       AND v.processing_status NOT IN ('processed','ignored'));
   CONTINUE WHEN EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id
     AND f.donation_id=p_donation_id AND f.state='pending');
   -- Core still waits for the end of a dispute it holds. That task stays, but no longer
   -- as a message nobody recorded.
   UPDATE public.mission_control_tasks t SET issue_type='payment_dispute',updated_at=now()
    WHERE t.tenant_id=p_tenant_id AND t.id=v_task.id AND EXISTS (SELECT 1 FROM public.gift_disputes c
      WHERE c.tenant_id=p_tenant_id AND c.donation_id=p_donation_id AND c.status IN ('open','warning'));
   CONTINUE WHEN FOUND;
   UPDATE public.mission_control_tasks t SET status='completed',completed_at=now(),updated_at=now(),description=p_description
    WHERE t.tenant_id=p_tenant_id AND t.id=v_task.id;
 END LOOP;
END $$;

-- What becomes of an older message when a person settled a later one that already told how
-- its refund or dispute ended: it ends without a change, or, when it speaks of other refunds
-- as well, goes to the list. NULL when no such settled message exists.
CREATE FUNCTION private.check_settled_message(e public.stripe_connect_events)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE later uuid;
BEGIN
 SELECT private.settled_final_message(e.tenant_id,e.provider_account_id,e.livemode,m->>'id',e.event_created_at) AS id INTO later
   FROM jsonb_array_elements(CASE WHEN jsonb_typeof(e.raw_payload#>'{data,object,refunds,data}')='array'
     THEN e.raw_payload#>'{data,object,refunds,data}' ELSE jsonb_build_array(e.raw_payload#>'{data,object}') END) m
  WHERE coalesce(m->>'status','') NOT IN ('failed','canceled') ORDER BY 1 NULLS LAST LIMIT 1;
 IF later IS NULL THEN RETURN NULL; END IF;
 IF e.event_type='charge.refunded' THEN RETURN private.stop_deferred_event(e.tenant_id,e.id,false); END IF;
 UPDATE public.stripe_connect_events v SET processing_status='ignored',processed_at=clock_timestamp(),updated_at=clock_timestamp(),
   processing_outcome=v.processing_outcome||jsonb_build_object('outcome','settled_by_later_message','awaiting_stage',false,'reconciled_by',later)
  WHERE v.tenant_id=e.tenant_id AND v.id=e.id;
 PERFORM private.finish_message_tasks(e.tenant_id,e.id,(e.processing_outcome->>'donation_id')::uuid,
   'A later message, settled by a person, already told how this ended. Nothing changed on a gift.');
 RETURN '{}'::jsonb;
END $$;

-- What a person may see of a stopped refund or dispute message, and what the database lets
-- them decide. NULL when Giving hasn't given up on it. "seen" names everything the decision
-- rests on; the command compares it under the lock. The digest of the whole message is in it,
-- because the provider's IDs in that message are shown to nobody: without it a person who
-- may not see amounts could find one by trying.
CREATE FUNCTION private.stopped_provider_message(p_tenant_id uuid, p_event_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
 e public.stripe_connect_events%ROWTYPE; obj jsonb; d record; r private.gift_refunds%ROWTYPE; c public.gift_disputes%ROWTYPE;
 is_dispute boolean; is_charge boolean; pi text; reference text; told text; amount_key text; v_amount bigint; v_currency text; valid boolean;
 cause text; settle text; core jsonb; items jsonb; item jsonb; found_cause text; unidentified integer:=0; target jsonb;
 cash_open bigint; may_identify boolean:=false; may_retry boolean; request_open boolean; recorded_at timestamptz; result jsonb; stage uuid;
BEGIN
 IF p_tenant_id IS NULL OR p_tenant_id::text IS DISTINCT FROM pg_catalog.current_setting('app.current_tenant_id',true) THEN
   RAISE EXCEPTION 'stopped_provider_message: another organization is entered' USING ERRCODE='42501';
 END IF;
 SELECT * INTO e FROM public.stripe_connect_events v WHERE v.tenant_id=p_tenant_id AND v.id=p_event_id;
 IF NOT FOUND OR NOT private.provider_message_stopped(e) THEN RETURN NULL; END IF;
 obj:=e.raw_payload#>'{data,object}'; is_dispute:=e.event_type LIKE 'charge.dispute.%'; is_charge:=e.event_type='charge.refunded';
 pi:=CASE WHEN obj->>'payment_intent' ~ '^pi_[A-Za-z0-9]+$' THEN obj->>'payment_intent' END;
 reference:=obj->>'id'; amount_key:=CASE WHEN is_charge THEN 'amount_refunded' ELSE 'amount' END;
 v_currency:=CASE WHEN obj->>'currency' ~ '^[a-z]{3}$' THEN obj->>'currency' END;
 IF jsonb_typeof(obj->amount_key)='number'
    AND obj->>amount_key ~ '^[1-9][0-9]{0,14}$' THEN
   v_amount:=(obj->>amount_key)::bigint;
 END IF;
 told:=CASE WHEN is_charge THEN 'succeeded' WHEN is_dispute THEN CASE
     WHEN obj->>'status' IN ('warning_needs_response','warning_under_review') THEN 'warning'
     WHEN obj->>'status' IN ('warning_closed','prevented') THEN 'closed'
     WHEN obj->>'status' IN ('needs_response','under_review') THEN 'open'
     WHEN obj->>'status' IN ('lost','won') THEN obj->>'status' END
   WHEN obj->>'status' IN ('pending','requires_action') THEN 'pending' WHEN obj->>'status' IN ('failed','canceled') THEN 'failed'
   WHEN obj->>'status'='succeeded' THEN 'succeeded' END;
 valid:=(e.raw_payload->>'account'=e.provider_account_id AND e.raw_payload->'livemode'=to_jsonb(e.livemode)
   AND e.raw_payload->>'type'=e.event_type AND pi IS NOT NULL AND v_amount IS NOT NULL AND v_currency IS NOT NULL AND told IS NOT NULL
   AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(e.livemode))
   AND CASE WHEN is_charge THEN obj->>'object'='charge'
     WHEN is_dispute THEN obj->>'object'='dispute' AND reference ~ '^(dp|du)_[A-Za-z0-9]+$' AND e.raw_payload->>'id'=e.stripe_event_id
     ELSE obj->>'object'='refund' AND reference ~ '^re_[A-Za-z0-9]+$' AND (e.event_type<>'refund.failed' OR obj->>'status'='failed') END) IS TRUE;
 SELECT v.id,v.amount,v.currency,v.intake_format,v.refund_amount,v.status INTO d FROM public.donations v
  WHERE v.tenant_id=p_tenant_id AND v.stripe_payment_intent_id=pi AND ((v.provider_account_ref=e.provider_account_id AND v.livemode=e.livemode)
    OR (v.intake_format<>'line_based' AND v.provider_account_ref IS NULL))
  ORDER BY v.intake_format='line_based' DESC,v.id LIMIT 1;
 SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=d.id;

 IF is_dispute THEN
   SELECT v.* INTO c FROM public.gift_disputes v WHERE v.tenant_id=p_tenant_id AND v.provider_account_ref=e.provider_account_id
     AND v.livemode=e.livemode AND v.dispute_id=reference;
   IF FOUND THEN core:=jsonb_build_object('state',c.status,'amount',c.amount_cents,'currency',c.currency,'sameGift',c.donation_id IS NOT DISTINCT FROM d.id); END IF;
   IF NOT valid THEN cause:='incomplete';
     IF c.id IS NOT NULL AND c.observed_at>=e.event_created_at AND (told IS DISTINCT FROM 'lost' OR c.status IN ('lost','won'))
        AND (obj->>'status' IS NULL OR obj->>'status' NOT LIKE 'appeal%')
        AND (v_amount IS NULL OR v_amount=c.amount_cents) AND (v_currency IS NULL OR v_currency=c.currency)
        AND (pi IS NULL OR pi=c.payment_intent_id) THEN settle:='superseded'; END IF;
   ELSIF c.id IS NOT NULL AND (c.donation_id IS DISTINCT FROM d.id OR c.amount_cents<>v_amount OR c.currency<>v_currency) THEN cause:='dispute_differs';
   ELSIF c.id IS NOT NULL AND (c.status=told OR (c.status='lost' AND told IN ('warning','open'))
       OR (c.observed_at>=e.event_created_at AND CASE told WHEN 'warning' THEN true WHEN 'open' THEN c.status<>'warning'
         WHEN 'closed' THEN c.status<>'warning' WHEN 'lost' THEN c.status='won' ELSE false END)) THEN
     cause:='already_recorded'; settle:='already_recorded';
   ELSIF d.id IS NULL THEN cause:='no_gift';
   ELSIF v_currency<>d.currency THEN cause:='other_currency';
   ELSIF v_amount>d.amount THEN cause:='above_gift';
   ELSIF d.intake_format<>'line_based' THEN cause:='earlier_gift';
   ELSIF stage IS NULL THEN cause:='payment_not_recorded';
   ELSIF told IN ('open','lost') AND v_amount>private.available_dispute_cents(p_tenant_id,d.id,reference,NULL,NULL) THEN cause:='above_balance';
   ELSE cause:='ready'; END IF;
   -- What Giving can record, it records. A person settles only the end of a case that
   -- Giving can never record.
   IF settle IS NULL AND valid AND told IN ('won','closed') AND cause NOT IN ('ready','payment_not_recorded','no_gift') AND e.event_type<>'charge.dispute.funds_withdrawn' AND c.id IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.stripe_connect_events o WHERE o.tenant_id=p_tenant_id AND o.provider_account_id=e.provider_account_id
        AND o.livemode=e.livemode AND o.id<>e.id AND o.processing_status NOT IN ('processed','ignored') AND o.event_type LIKE 'charge.dispute.%'
        AND o.raw_payload#>>'{data,object,id}'=reference
        AND coalesce(o.raw_payload#>>'{data,object,status}','') NOT IN ('won','warning_closed','prevented','warning_needs_response','warning_under_review')) THEN
     settle:='no_money_moved';
   END IF;
 ELSIF is_charge THEN
   items:=CASE WHEN jsonb_typeof(obj#>'{refunds,data}')='array' THEN obj#>'{refunds,data}' ELSE '[]'::jsonb END;
   core:=(SELECT CASE WHEN count(*)>0 THEN jsonb_build_object('state','confirmed','amount',sum(f.amount),'currency',min(f.currency),'sameGift',true) END
     FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id AND f.donation_id=d.id AND f.state='confirmed');
   IF NOT valid OR EXISTS (SELECT 1 FROM jsonb_array_elements(items) m WHERE (m->>'object'='refund' AND m->>'id' ~ '^re_[A-Za-z0-9]+$'
       AND jsonb_typeof(m->'amount')='number' AND m->>'amount' ~ '^[1-9][0-9]{0,14}$' AND m->>'currency' ~ '^[a-z]{3}$'
       AND m->>'status' IN ('pending','requires_action','succeeded','failed','canceled')
       AND (NOT m?'payment_intent' OR m->>'payment_intent'=pi)) IS NOT TRUE) THEN cause:='incomplete';
   ELSIF d.id IS NULL THEN cause:='no_gift';
   ELSE
     FOR item IN SELECT m FROM jsonb_array_elements(items) m LOOP
       found_cause:=private.refund_message_cause(e,d.id,item);
       IF found_cause='refund_unidentified' THEN unidentified:=unidentified+1; target:=item; END IF;
       IF found_cause NOT IN ('already_recorded','ready') OR (found_cause='ready' AND cause IS NULL) THEN
         cause:=CASE WHEN cause IS NULL OR cause='ready' THEN found_cause ELSE cause END;
       END IF;
     END LOOP;
     -- The message names what the payment had refunded by then. Its own list explains that
     -- total, or the refunds that were made by then do. One that failed later still counts
     -- in it, but only when a message had called it paid by then.
     IF cause IS NULL AND ((jsonb_array_length(items)>0 AND obj#>'{refunds,has_more}' IS DISTINCT FROM 'true'::jsonb
          AND (SELECT count(*)=count(DISTINCT m->>'id') AND sum((m->>'amount')::bigint) FILTER (WHERE m->>'status'='succeeded')=v_amount
                 FROM jsonb_array_elements(items) m))
        OR (SELECT sum(f.amount)=v_amount AND min(f.currency)=v_currency AND max(f.currency)=v_currency FROM private.gift_refunds f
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
                      AND (m->>'created')::bigint<=extract(epoch FROM e.event_created_at)))))) IS TRUE THEN
       cause:='already_recorded'; settle:='already_recorded';
       IF coalesce((core->>'amount')::bigint,0)<v_amount THEN
         core:=jsonb_build_object('state','failed','amount',coalesce((core->>'amount')::bigint,0),'currency',v_currency,'sameGift',true);
       END IF;
     END IF;
     cause:=coalesce(cause,'total_incomplete');
   END IF;
 ELSE
   SELECT v.* INTO r FROM private.gift_refunds v WHERE v.tenant_id=p_tenant_id AND v.account=e.provider_account_id
     AND v.livemode=e.livemode AND v.refund_id=reference;
   IF FOUND THEN core:=jsonb_build_object('state',r.state,'amount',r.amount,'currency',r.currency,'sameGift',r.donation_id IS NOT DISTINCT FROM d.id);
   ELSE core:=(SELECT jsonb_build_object('state','earlier','amount',f.amount,'currency',f.currency,'sameGift',f.donation_id IS NOT DISTINCT FROM d.id)
     FROM private.legacy_refund_effects f WHERE f.tenant_id=p_tenant_id AND f.refund_id=reference ORDER BY f.donation_id LIMIT 1); END IF;
   IF core IS NULL THEN core:=(SELECT jsonb_build_object('state','asked','amount',max(a.requested_amount),'currency',d.currency,'sameGift',bool_and(a.donation_id IS NOT DISTINCT FROM d.id))
     FROM public.contribution_refund_attempts a WHERE a.tenant_id=p_tenant_id AND a.provider_reference_id=reference HAVING count(*)>0); END IF;
   -- Money the gift shows as paid back without the provider's ID may be this refund.
   IF core IS NULL THEN core:=(SELECT jsonb_build_object('state','unidentified','amount',u.unidentified,'currency',d.currency,'sameGift',true)
     FROM private.unposted_refund_cash(p_tenant_id,d.id,NULL,NULL) u WHERE u.unidentified>0); END IF;
   IF NOT valid THEN cause:='incomplete';
     SELECT l.event_created_at INTO recorded_at FROM public.stripe_connect_events l WHERE l.tenant_id=p_tenant_id AND l.id=r.last_event_id;
     IF r.state IN ('confirmed','failed') AND recorded_at>=e.event_created_at
        AND (v_amount IS NULL OR v_amount=r.amount) AND (v_currency IS NULL OR v_currency=r.currency)
        AND (pi IS NULL OR r.donation_id IS NOT DISTINCT FROM d.id) THEN settle:='superseded'; END IF;
   ELSE
     cause:=private.refund_message_cause(e,d.id,obj);
     IF cause='already_recorded' THEN settle:='already_recorded';
     ELSIF cause='refund_unidentified' THEN unidentified:=1; target:=obj; END IF;
   END IF;
   IF settle IS NULL AND valid AND told='failed' AND r.refund_id IS NULL AND core IS NULL
      AND cause NOT IN ('ready','payment_not_recorded','no_gift')
      AND NOT coalesce(obj->'metadata' ? 'asym_operation',false)
      AND NOT EXISTS (SELECT 1 FROM public.donations v WHERE v.tenant_id=p_tenant_id AND reference=ANY(v.stripe_refund_ids))
      AND NOT EXISTS (SELECT 1 FROM public.contribution_refund_attempts a WHERE a.tenant_id=p_tenant_id AND a.donation_id=d.id
        AND a.state='claimed' AND a.provider_reference_id IS NULL)
      AND NOT EXISTS (SELECT 1 FROM private.posted_refund_reservations v WHERE v.tenant_id=p_tenant_id
        AND (v.refund_id=reference OR (v.donation_id=d.id AND v.state='held' AND v.refund_id IS NULL AND v.amount=v_amount)))
      AND NOT EXISTS (SELECT 1 FROM public.stripe_connect_events o
        CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.raw_payload#>'{data,object,refunds,data}')='array'
          THEN o.raw_payload#>'{data,object,refunds,data}' ELSE jsonb_build_array(o.raw_payload#>'{data,object}') END) m
        WHERE o.tenant_id=p_tenant_id AND o.provider_account_id=e.provider_account_id AND o.livemode=e.livemode AND o.id<>e.id
          AND o.processing_status NOT IN ('processed','ignored') AND (o.event_type LIKE 'charge.refund%' OR o.event_type LIKE 'refund.%')
          AND m->>'id'=reference AND coalesce(m->>'status','') NOT IN ('failed','canceled')) THEN
     settle:='no_money_moved';
   END IF;
 END IF;

 IF settle IS NULL AND valid AND d.id IS NULL AND e.processing_status='deferred' AND e.processing_outcome->>'reason'='unmatched_payment'
    AND e.processing_outcome->>'awaiting_stage' IS NOT DISTINCT FROM 'true' AND NOT e.processing_outcome ? 'recovery_attempt'
    AND NOT coalesce(obj->'metadata' ? 'asym_operation' OR obj->'metadata' ? 'asym_intake',false)
    AND NOT private.payment_known_to_core(p_tenant_id,e.provider_account_id,e.livemode,pi,
      CASE WHEN is_charge THEN reference ELSE obj->>'charge' END) THEN
   -- The answer to one of these requests may name this very payment.
   request_open:=EXISTS (SELECT 1 FROM public.donation_saga_outbox o WHERE o.tenant_id=p_tenant_id AND o.kind='provider_request'
     AND o.request_kind='create_payment' AND o.provider_account_ref=e.provider_account_id AND o.livemode=e.livemode
     AND o.first_sent_at IS NOT NULL AND o.status IN ('sending','retry_wait','parked'));
   IF NOT request_open THEN settle:='outside_core'; END IF;
 END IF;
 IF e.processing_status='dead_letter' AND settle IS NULL AND cause='ready' THEN cause:='not_read'; END IF;

 -- The gift shows a refund without the provider's ID. It can be this one only when this
 -- message alone claims it, the amounts are the same, and no ID on the gift is unexplained.
 IF unidentified=1 AND target->>'status'='succeeded' THEN
   SELECT u.unidentified INTO cash_open FROM private.unposted_refund_cash(p_tenant_id,d.id,NULL,NULL) u;
   core:=jsonb_build_object('state','unidentified','amount',cash_open,'currency',d.currency,'sameGift',true);
   may_identify:=cash_open=(target->>'amount')::bigint AND NOT EXISTS (
     SELECT 1 FROM public.donations v CROSS JOIN LATERAL unnest(v.stripe_refund_ids) known(id)
      WHERE v.tenant_id=p_tenant_id AND v.id=d.id
        AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=v.tenant_id AND f.donation_id=v.id AND f.refund_id=known.id)
        AND NOT EXISTS (SELECT 1 FROM private.legacy_refund_effects f WHERE f.tenant_id=v.tenant_id AND f.donation_id=v.id AND f.refund_id=known.id AND f.amount IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM public.contribution_refund_attempts a WHERE a.tenant_id=v.tenant_id AND a.donation_id=v.id
          AND a.provider_reference_id=known.id AND a.state='finalized'));
 END IF;
 -- Giving itself takes up a message that waits for its payment. A try before that would
 -- only use up its one automatic attempt.
 may_retry:=e.processing_status='dead_letter' OR e.processing_outcome->>'awaiting_stage' IS DISTINCT FROM 'true'
   OR e.processing_outcome ? 'recovery_attempt';

 result:=jsonb_strip_nulls(jsonb_build_object(
   'what',CASE WHEN is_dispute THEN 'dispute' WHEN is_charge THEN 'refund_total' ELSE 'refund' END,
   'told',told,'toldAt',e.event_created_at,'testMode',NOT e.livemode,'cause',cause,'settle',settle,
   'canRetry',may_retry,'canIdentify',may_identify,'requestOpen',CASE WHEN request_open THEN true END,'amount',v_amount,'currency',v_currency,'core',core,
   'giftAmount',d.amount,'giftCurrency',d.currency,
   -- What was paid never changes in Core. Correcting the gift helps only where a person
   -- entered less than that.
   'giftLowered',CASE WHEN cause IN ('above_balance','lines_changed') THEN (SELECT sum(n.amount_delta_cents)<0 FROM public.posted_gifts g
     JOIN public.posted_gift_entries n ON n.tenant_id=g.tenant_id AND n.posted_gift_id=g.id
     WHERE g.tenant_id=p_tenant_id AND g.donation_id=d.id AND n.entry_kind='correction_delta') END,
   'contributionId',CASE WHEN d.intake_format='legacy_header' OR d.status IN ('processing','completed','failed','refunded') THEN d.id END));
 RETURN result||jsonb_build_object('identifies',CASE WHEN may_identify THEN target->>'id' END,'donation',d.id,'payment',pi,
   'seen',encode(sha256(convert_to((result||jsonb_build_object('event',e.id,'attempt',e.process_attempts,'status',e.processing_status,
     'donation',d.id,'refunded',d.refund_amount,'payload',e.payload_sha256))::text,'UTF8')),'hex'));
END $$;

CREATE FUNCTION private.decide_provider_message(ctx tenant_guard.command_context, p_event_id uuid, p_generation integer,
  p_action text, p_reason text, p_choice jsonb)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE
 e record; prior record; message jsonb; decided text:=CASE p_action WHEN 'retry' THEN 'retried' ELSE 'abandoned' END;
 pi text;
BEGIN
 IF p_action NOT IN ('retry','abandon') OR jsonb_typeof(p_choice) IS DISTINCT FROM 'object'
    OR p_choice-ARRAY['seen','as','identify']<>'{}'::jsonb OR (p_choice->>'seen' ~ '^[0-9a-f]{64}$') IS NOT TRUE
    OR (p_action='abandon')<>(p_choice?'as') OR (p_choice?'identify' AND (p_action<>'retry' OR p_choice->'identify'<>'true'::jsonb)) THEN
   RAISE EXCEPTION 'Invalid decision' USING ERRCODE='22023';
 END IF;
 IF pg_catalog.current_setting('transaction_isolation')<>'read committed' THEN
   RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
 END IF;
 -- The command holds the event, as Giving's own work does first.
 SELECT v.id,v.provider_account_id,v.livemode,v.event_type,v.processing_status,v.process_attempts,v.processing_outcome,v.raw_payload INTO STRICT e
   FROM public.stripe_connect_events v WHERE v.tenant_id=ctx.tenant_id AND v.id=p_event_id;
 IF NOT (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'charge.dispute.%') THEN
   RAISE EXCEPTION 'Only a retry is available' USING ERRCODE='22023';
 END IF;
 SELECT r.outcome,r.actor_user_id INTO prior FROM public.parked_provider_resolutions r
  WHERE r.tenant_id=ctx.tenant_id AND r.item_kind='event' AND r.item_id=p_event_id AND r.attempt_generation=p_generation;
 IF FOUND THEN
   IF prior.outcome=decided AND prior.actor_user_id=ctx.actor_id THEN RETURN jsonb_build_object('outcome',decided,'replayed',true); END IF;
   RAISE EXCEPTION 'Item already decided' USING ERRCODE='55000',HINT='PARKED_ALREADY_DECIDED';
 END IF;
 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF p_choice?'identify' THEN
   -- The trigger on the gift gives these messages back as well. Take them before the gift, as a job does.
   PERFORM v.id FROM public.stripe_connect_events v WHERE v.tenant_id=ctx.tenant_id AND v.provider_account_id=e.provider_account_id
     AND v.livemode=e.livemode AND v.processing_status='deferred' AND v.processing_outcome ? 'unidentified_refund'
     AND v.raw_payload#>>'{data,object,payment_intent}'=pi ORDER BY v.id FOR NO KEY UPDATE;
 END IF;
 IF p_action='abandon' THEN
   -- An adoption and a new payment message both hold the account.
   PERFORM a.id FROM public.payment_provider_accounts a WHERE a.tenant_id=ctx.tenant_id
     AND a.provider_account_id=e.provider_account_id AND a.livemode=e.livemode FOR NO KEY UPDATE;
 END IF;
 PERFORM d.id FROM public.donations d WHERE d.tenant_id=ctx.tenant_id AND d.provider_account_ref=e.provider_account_id
   AND d.livemode=e.livemode AND d.stripe_payment_intent_id=pi FOR NO KEY UPDATE;
 IF NOT FOUND AND pi ~ '^pi_[A-Za-z0-9]+$' THEN
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
     ctx.tenant_id::text||':'||e.provider_account_id||':'||e.livemode::text||':'||pi,2681));
 END IF;
 IF e.event_type LIKE 'charge.dispute.%' AND e.raw_payload#>>'{data,object,id}' IS NOT NULL THEN
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
     e.provider_account_id||e.livemode::text||(e.raw_payload#>>'{data,object,id}'),2681));
 END IF;
 IF p_action='abandon' AND pi IS NOT NULL THEN
   -- The last lock, shared only with private.return_settled_messages: the payment gets its
   -- gift either before this reads whether Core knows it, or after this has committed.
   PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
     ctx.tenant_id::text||':'||e.provider_account_id||':'||e.livemode::text||':'||pi,3702));
 END IF;
 message:=private.stopped_provider_message(ctx.tenant_id,p_event_id);
 IF message IS NULL OR e.process_attempts<>p_generation OR message->>'seen'<>p_choice->>'seen' THEN
   RAISE EXCEPTION 'Message changed' USING ERRCODE='55000',HINT='PARKED_GENERATION_CHANGED';
 END IF;
 IF p_action='abandon' AND (message->>'settle'=p_choice->>'as') IS NOT TRUE THEN
   RAISE EXCEPTION 'The message may name money that Core does not hold' USING ERRCODE='55000',HINT='PARKED_MESSAGE_HOLDS_MONEY';
 END IF;
 IF p_choice?'identify' AND message->'canIdentify'<>'true'::jsonb THEN
   RAISE EXCEPTION 'The gift does not show this refund' USING ERRCODE='55000',HINT='PARKED_REFUND_NOT_SHOWN';
 END IF;
 IF p_action='retry' AND message->'canRetry'<>'true'::jsonb THEN
   RAISE EXCEPTION 'Giving waits for the payment itself' USING ERRCODE='55000',HINT='PARKED_WAITS_FOR_PAYMENT';
 END IF;

 INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
   source_donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
 VALUES(ctx.tenant_id,'event',p_event_id,p_generation,decided,p_reason,ctx.actor_id,ctx.assignment_id,
   (SELECT d.id FROM public.donations d WHERE d.tenant_id=ctx.tenant_id AND d.id=(message->>'donation')::uuid),
   p_event_id,e.provider_account_id,e.livemode,message->>'payment');
 INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
 VALUES(ctx.tenant_id,ctx.actor_id,'parked_provider_work_resolved','event',p_event_id::text,
   jsonb_build_object('outcome',decided,'generation',p_generation,'assignment_id',ctx.assignment_id));

 IF p_action='retry' THEN
   IF e.processing_status='dead_letter' THEN
     -- Reading the message takes one attempt, and Giving's own work on it the next.
     UPDATE public.stripe_connect_events v SET processing_status='failed',dead_letter_at=NULL,
       max_attempts=greatest(v.max_attempts,v.process_attempts+2),next_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
      WHERE v.tenant_id=ctx.tenant_id AND v.id=p_event_id;
   ELSE
     UPDATE public.stripe_connect_events v SET max_attempts=greatest(v.max_attempts,v.process_attempts+1),
       next_attempt_at=clock_timestamp(),updated_at=clock_timestamp(),
       processing_outcome=(v.processing_outcome-ARRAY['refund_attempt','dispute_attempt','stage_missing_at_claim'])
         ||CASE WHEN v.processing_outcome->>'outcome'='needs_review' THEN '{"review_retry":true}'::jsonb ELSE '{}'::jsonb END
         ||'{"outcome":"deferred_to_wp8c"}'::jsonb
      WHERE v.tenant_id=ctx.tenant_id AND v.id=p_event_id;
   END IF;
   IF p_choice?'identify' THEN
     UPDATE public.donations d SET stripe_refund_ids=array_append(coalesce(d.stripe_refund_ids,'{}'),message->>'identifies'),updated_at=now()
      WHERE d.tenant_id=ctx.tenant_id AND d.id=(message->>'donation')::uuid;
     IF NOT FOUND THEN RAISE EXCEPTION 'Gift unavailable' USING ERRCODE='P0002'; END IF;
   END IF;
   UPDATE public.mission_control_tasks t SET status='open',description='Giving is trying this message again.',updated_at=now()
    WHERE t.tenant_id=ctx.tenant_id AND t.status IN ('open','in_progress') AND t.issue_type<>'provider_event_dead_letter'
      AND EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=t.tenant_id AND l.task_id=t.id
        AND l.record_type='stripe_connect_event' AND l.record_id=p_event_id::text);
   RETURN jsonb_build_object('outcome','retried','replayed',false);
 END IF;

 UPDATE public.stripe_connect_events v SET processing_status='ignored',dead_letter_at=NULL,processed_at=clock_timestamp(),
   updated_at=clock_timestamp(),processing_outcome=v.processing_outcome||jsonb_build_object('outcome','settled_without_change',
     'settled_as',message->>'settle','settled_generation',p_generation,'awaiting_stage',false)
  WHERE v.tenant_id=ctx.tenant_id AND v.id=p_event_id;
 IF message->>'settle'='outside_core' THEN
   UPDATE public.payment_event_cases c SET resolution='dismissed',resolution_reason='A person settled the message of this payment as one from outside Core',resolved_by=ctx.actor_id,
     resolved_assignment_id=ctx.assignment_id,resolved_at=clock_timestamp(),
     resolution_details=jsonb_build_object('evidence_event_id',p_event_id,'donation_id',NULL,'settled_event_id',p_event_id)
    FROM public.stripe_connect_events a WHERE c.tenant_id=ctx.tenant_id AND c.kind='unmatched_payment' AND c.provenance='event'
      -- Only the case of the message. The payment's own case stays: a person may still adopt it.
      AND c.id=(e.processing_outcome->>'case_id')::uuid
      AND c.payment_object_id=pi AND c.resolved_at IS NULL AND a.tenant_id=c.tenant_id AND a.id=c.event_id
      AND a.provider_account_id=e.provider_account_id AND a.livemode=e.livemode
      -- Another message about this payment still waits on the same case.
      AND NOT EXISTS (SELECT 1 FROM public.stripe_connect_events o WHERE o.tenant_id=c.tenant_id AND o.processing_status='deferred'
        AND o.processing_outcome->>'case_id'=c.id::text);
 END IF;
 PERFORM private.finish_message_tasks(ctx.tenant_id,p_event_id,(message->>'donation')::uuid,
   'A person settled the message of the payment provider without a change to a gift.');
 RETURN jsonb_build_object('outcome','abandoned','settledAs',message->>'settle','replayed',false);
END $$;

-- A payment gets its gift, by its own message or because a person adopted it. Messages
-- settled as "outside Core" for that payment were settled on a wrong ground: they wait
-- for Giving again, as if nobody had decided, on the one open case of the payment. The
-- decision itself stays on record. next_attempt_at keeps the order in which they stopped.
CREATE FUNCTION private.return_settled_messages()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
DECLARE settled record; v_case uuid; v_task uuid;
BEGIN
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
   NEW.tenant_id::text||':'||NEW.provider_account_ref||':'||NEW.livemode::text||':'||NEW.stripe_payment_intent_id,3702));
 FOR settled IN SELECT v.id,(v.processing_outcome->>'task_id')::uuid AS task,(v.processing_outcome->>'case_id')::uuid AS parked
     FROM public.parked_provider_resolutions r
     JOIN public.stripe_connect_events v ON v.tenant_id=r.tenant_id AND v.id=r.item_id
     WHERE r.tenant_id=NEW.tenant_id AND r.item_kind='event' AND r.outcome='abandoned' AND r.payment_object_id=NEW.stripe_payment_intent_id
       AND r.provider_account_ref=NEW.provider_account_ref AND r.livemode=NEW.livemode
       AND v.processing_status='ignored' AND v.processing_outcome->>'settled_as'='outside_core'
     ORDER BY v.id FOR NO KEY UPDATE OF v LOOP
   IF v_case IS NULL THEN
     SELECT c.id,t.id INTO v_case,v_task FROM public.payment_event_cases c
       JOIN public.stripe_connect_events a ON a.tenant_id=c.tenant_id AND a.id=c.event_id
       JOIN public.mission_control_task_links l ON l.tenant_id=c.tenant_id AND l.record_type='payment_event_case'
         AND l.record_id=c.id::text AND l.relationship='deferred_payment_unmatched'
       JOIN public.mission_control_tasks t ON t.tenant_id=l.tenant_id AND t.id=l.task_id
      WHERE c.tenant_id=NEW.tenant_id AND c.kind='unmatched_payment' AND c.payment_object_id=NEW.stripe_payment_intent_id
        AND c.resolved_at IS NULL AND a.provider_account_id=NEW.provider_account_ref AND a.livemode=NEW.livemode
        AND t.status IN ('open','in_progress')
      ORDER BY t.created_at,t.id LIMIT 1;
     IF v_case IS NULL THEN
       v_case:=settled.parked; v_task:=settled.task;
       UPDATE public.payment_event_cases c SET resolution=NULL,resolution_reason=NULL,resolved_by=NULL,resolved_assignment_id=NULL,
         resolved_at=NULL,resolution_details=NULL
        WHERE c.tenant_id=NEW.tenant_id AND c.id=v_case AND c.resolution='dismissed' AND c.resolution_details ? 'settled_event_id';
       UPDATE public.mission_control_tasks t SET status='open',completed_at=NULL,updated_at=now(),
         description='Core has the payment now. Giving takes this message up again.'
        WHERE t.tenant_id=NEW.tenant_id AND t.id=v_task AND t.status NOT IN ('open','in_progress');
     END IF;
   END IF;
   INSERT INTO public.mission_control_task_links(tenant_id,task_id,record_type,record_id,relationship)
   SELECT NEW.tenant_id,v_task,'stripe_connect_event',settled.id::text,'payment_event_deferred'
    WHERE NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=NEW.tenant_id AND l.task_id=v_task
      AND l.record_type='stripe_connect_event' AND l.record_id=settled.id::text);
   UPDATE public.stripe_connect_events v SET processing_status='deferred',updated_at=clock_timestamp(),
     processing_outcome=(v.processing_outcome-ARRAY['settled_as','settled_generation'])
       ||jsonb_build_object('outcome','needs_review','awaiting_stage',true,'case_id',v_case,'task_id',v_task)
    WHERE v.tenant_id=NEW.tenant_id AND v.id=settled.id;
 END LOOP;
 RETURN NULL;
END $$;

CREATE TRIGGER return_settled_messages AFTER INSERT OR UPDATE OF stripe_payment_intent_id ON public.donations
 FOR EACH ROW WHEN (NEW.stripe_payment_intent_id IS NOT NULL AND NEW.intake_format='line_based')
 EXECUTE FUNCTION private.return_settled_messages();

-- Giving records a message at last that it once couldn't read. The task about that ends with it.
CREATE FUNCTION private.finish_dead_letter_task()
RETURNS trigger
LANGUAGE plpgsql SET search_path = ''
AS $$
BEGIN
 UPDATE public.mission_control_tasks t SET status='completed',completed_at=now(),updated_at=now(),
   description='A new try recorded the message of the payment provider.'
  WHERE t.tenant_id=NEW.tenant_id AND t.status IN ('open','in_progress') AND t.issue_type='provider_event_dead_letter'
    AND EXISTS (SELECT 1 FROM public.mission_control_task_links l WHERE l.tenant_id=t.tenant_id AND l.task_id=t.id
      AND l.record_type='stripe_connect_event' AND l.record_id=NEW.id::text AND l.relationship='dead_lettered_event');
 RETURN NULL;
END $$;

CREATE TRIGGER finish_dead_letter_task AFTER UPDATE OF processing_status ON public.stripe_connect_events
 FOR EACH ROW WHEN (NEW.processing_status='processed' AND OLD.processing_status<>'processed'
   AND (NEW.event_type LIKE 'charge.refund%' OR NEW.event_type LIKE 'refund.%' OR NEW.event_type LIKE 'charge.dispute.%'))
 EXECUTE FUNCTION private.finish_dead_letter_task();

REVOKE ALL ON FUNCTION private.settled_final_message(uuid,text,boolean,text,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.check_settled_message(public.stripe_connect_events) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.finish_message_tasks(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.finish_dead_letter_task() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.return_settled_messages() FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.provider_message_stopped(public.stripe_connect_events) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.stopped_provider_messages(uuid,timestamptz,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.refund_message_cause(public.stripe_connect_events,uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.payment_known_to_core(uuid,text,boolean,text,text) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.stopped_provider_message(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.settled_final_message(uuid,text,boolean,text,timestamptz) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.check_settled_message(public.stripe_connect_events) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.finish_message_tasks(uuid,uuid,uuid,text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.provider_message_stopped(public.stripe_connect_events) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.stopped_provider_messages(uuid,timestamptz,uuid,integer) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.stopped_provider_message(uuid,uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb) TO tenant_guard;
GRANT UPDATE(stripe_refund_ids) ON public.donations TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE
 change record; definition text;
BEGIN
 FOR change IN SELECT * FROM (VALUES
  ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)',
   $old$   IF p_action<>'retry' OR p_event IS NOT NULL OR p_lines IS NOT NULL THEN$old$,
   $new$   IF p_event IS NULL AND p_lines IS NOT NULL THEN
     RETURN private.decide_provider_message(ctx,p_id,p_generation,p_action,reason,p_lines);
   END IF;
   IF p_action<>'retry' OR p_event IS NOT NULL OR p_lines IS NOT NULL THEN$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$  FROM page p CROSS JOIN visible v
$old$,
   $new$  FROM page p CROSS JOIN visible v
  LEFT JOIN LATERAL (SELECT private.stopped_provider_message(p_tenant,p.id) AS message WHERE p.kind='event') stopped ON true
$new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$  ORDER BY created_at DESC,id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED$old$,
   $new$  UNION ALL
  (SELECT 'event',m.event_id,m.received_at FROM private.stopped_provider_messages(p_tenant,p_before,p_id,p_limit+1) m)
  ORDER BY created_at DESC,id DESC LIMIT p_limit+1
 ), page AS MATERIALIZED$new$),
  -- A row that is no case has no kind of case to compare. Without asking first what the row
  -- is, the list would read every message of the account twice for each stopped message.
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$   'canDismiss',CASE WHEN c.kind='unmatched_payment' AND $old$,
   $new$   'canDismiss',CASE WHEN p.kind='event_case' AND c.kind='unmatched_payment' AND $new$),
  ('private.parked_work_page(uuid,timestamp with time zone,uuid,integer)',
   $old$   'donationId',coalesce(o.donation_id,c.donation_id),$old$,
   $new$   'message',CASE WHEN stopped.message IS NOT NULL THEN jsonb_strip_nulls(
      (stopped.message-ARRAY['donation','payment','identifies','core','amount','currency','giftAmount','giftCurrency'])||jsonb_build_object(
      'core',CASE WHEN stopped.message?'core' THEN jsonb_build_object('state',stopped.message#>'{core,state}','sameGift',stopped.message#>'{core,sameGift}',
        'amount',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message#>'{core,amount}' END,
        'currency',CASE WHEN 'currency'=ANY(v.fields) THEN stopped.message#>'{core,currency}' END) END,
      'amount',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'amount' END,
      'currency',CASE WHEN 'currency'=ANY(v.fields) THEN stopped.message->'currency' END,
      'giftAmount',CASE WHEN 'amount'=ANY(v.fields) THEN stopped.message->'giftAmount' END,
      'giftCurrency',CASE WHEN 'currency'=ANY(v.fields) THEN stopped.message->'giftCurrency' END)) END,
   'donationId',coalesce(o.donation_id,c.donation_id),$new$),
  ('private.payment_event_cases_rules()',
   $old$  IF OLD.resolved_at IS NOT NULL AND (NEW IS NOT DISTINCT FROM OLD) IS NOT TRUE THEN$old$,
   $new$  -- A case that only fell with a settled message opens again when its payment gets a gift.
  IF OLD.resolution = 'dismissed' AND OLD.resolution_details ? 'settled_event_id' AND NEW.resolved_at IS NULL THEN
    RETURN NEW;
  END IF;

  IF OLD.resolved_at IS NOT NULL AND (NEW IS NOT DISTINCT FROM OLD) IS NOT TRUE THEN$new$),
  ('private.claim_deferred_event(uuid,uuid,text)',
   $old$ pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF recovery$old$,
   $new$ -- A person may have settled a later message that already told how this ended.
 details:=private.check_settled_message(e);
 IF details IS NOT NULL THEN RETURN terminal||details; END IF;
 details:=e.processing_outcome;

 pi:=e.raw_payload#>>'{data,object,payment_intent}';
 IF recovery$new$),
  -- The opening of Core's own books waits for a message until Giving holds the same gift,
  -- amount and currency. One that differs stays on the list for a person.
  ('private.accounting_gift_changes_unfinished(uuid,uuid,date,uuid[])',
   $old$              AND r.refund_id = o.told ->> 'id'
$old$,
   $new$              AND r.refund_id = o.told ->> 'id'
              AND EXISTS (SELECT 1 FROM public.donations AS x
                WHERE x.tenant_id = r.tenant_id AND x.id = r.donation_id
                  AND x.stripe_payment_intent_id = o.told ->> 'payment_intent')
              AND pg_catalog.to_jsonb(r.amount) = o.told -> 'amount'
              AND r.currency = o.told ->> 'currency'
$new$),
  ('private.accounting_gift_changes_unfinished(uuid,uuid,date,uuid[])',
   $old$              AND c.dispute_id = o.told ->> 'id'
$old$,
   $new$              AND c.dispute_id = o.told ->> 'id'
              AND EXISTS (SELECT 1 FROM public.donations AS x
                WHERE x.tenant_id = c.tenant_id AND x.id = c.donation_id
                  AND x.stripe_payment_intent_id = o.told ->> 'payment_intent')
              AND pg_catalog.to_jsonb(c.amount_cents) = o.told -> 'amount'
              AND c.currency = o.told ->> 'currency'
$new$),
  ('private.reviewed_open_dispute_events(uuid,uuid)',
   $old$   AND e.processing_outcome->>'outcome'='needs_review' AND e.event_type LIKE 'charge.dispute.%'$old$,
   $new$   AND (e.processing_outcome->>'outcome'='needs_review' OR e.processing_outcome ? 'review_retry') AND e.event_type LIKE 'charge.dispute.%'$new$),
  ('private.unposted_refund_cash(uuid,uuid,text,uuid)',
   $old$OR e.processing_outcome?'unidentified_refund')$old$,
   $new$OR e.processing_outcome?'unidentified_refund' OR e.processing_outcome?'review_retry')$new$),
  -- A refund that ended without money still asks for a review, but holds none of the gift.
  ('private.unposted_refund_cash(uuid,uuid,text,uuid)',
   $old$max((item->>'amount')::bigint) AS amount$old$,
   $new$max(CASE WHEN item->>'status' IN ('failed','canceled') THEN 0 ELSE (item->>'amount')::bigint END) AS amount$new$),
  ('private.retry_identified_refunds()',
   $old$     next_attempt_at=pg_catalog.clock_timestamp()$old$,
   $new$     next_attempt_at=pg_catalog.clock_timestamp(),
     max_attempts=greatest(e.max_attempts,e.process_attempts+1)$new$)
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

COMMENT ON FUNCTION private.stopped_provider_message(uuid,uuid) IS
  'What stopped a refund or dispute message of the payment provider, what Core holds of it, and which decision a person may take on it (AL-3702).';
COMMENT ON FUNCTION private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb) IS
  'Tries a stopped refund or dispute message again, or ends it without a change to a gift (AL-3702).';

COMMIT;
