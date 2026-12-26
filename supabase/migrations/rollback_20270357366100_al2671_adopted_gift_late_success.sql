-- Down for 20270357366100_al2671_adopted_gift_late_success.sql. Restores the
-- previous text of the payment reducer and of the staff decision on parked work,
-- with the same owners and grants, and drops
-- private.date_adopted_gift_from_success and
-- private.lock_undated_adopted_gift_entity.
-- No row changes. A gift that was dated keeps its event, payment time and date,
-- which stay valid, and its audit row.
-- After this, a gift adopted without a payment time stays undated when its signed
-- success arrives and when finance closes a contradiction about it. A new apply
-- does not read those successes again. Only a contradiction that finance closes
-- after the new apply does, for that one gift.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('tenant_guard.money_apply_payment_event(uuid)'::regprocedure,
$old$       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
$old$,
$new$       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
      IF v_effect = 'succeeded' THEN
        PERFORM private.lock_undated_adopted_gift_entity(v_event.tenant_id, v_candidate);
      END IF;

$new$),
    ('tenant_guard.money_apply_payment_event(uuid)'::regprocedure,
$old$      IF FOUND THEN
        v_gift_id := NULL;
      ELSE
$old$,
$new$      IF FOUND THEN
        PERFORM private.date_adopted_gift_from_success(v_intake.id, NULL);
        v_gift_id := NULL;
      ELSE
$new$)
  ) AS edits(target, replacement, needle) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- The staff decision closes a contradiction without reading the success.
DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$   INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
    source_donation_id,donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
   VALUES(p_tenant_id,p_kind,p_id,p_generation,'abandoned',reason,$old$,
$new$   IF ec.kind='payment_contradiction' THEN
     SELECT r.donation_id INTO v_target FROM public.parked_provider_resolutions r
      WHERE r.tenant_id=p_tenant_id AND r.provider_account_ref=v_account AND r.livemode=v_mode
        AND r.payment_object_id=ec.payment_object_id AND r.outcome='adopted'
        AND r.item_kind='event_case' AND r.evidence_event_id IS NULL;
     IF FOUND AND private.lock_undated_adopted_gift_entity(p_tenant_id,v_target) THEN
       PERFORM d.id FROM public.donations d WHERE d.tenant_id=p_tenant_id AND d.id=v_target FOR NO KEY UPDATE;
     END IF;
   END IF;
   INSERT INTO public.parked_provider_resolutions(tenant_id,item_kind,item_id,attempt_generation,outcome,reason,actor_user_id,assignment_id,
    source_donation_id,donation_id,evidence_event_id,provider_account_ref,livemode,payment_object_id)
   VALUES(p_tenant_id,p_kind,p_id,p_generation,'abandoned',reason,$new$),
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$   RETURN jsonb_build_object('outcome','abandoned','donationId',v_source,'replayed',false);
$old$,
$new$   IF v_target IS NOT NULL THEN
     PERFORM private.date_adopted_gift_from_success(v_target,ctx.actor_id);
   END IF;
   RETURN jsonb_build_object('outcome','abandoned','donationId',v_source,'replayed',false);
$new$)
  ) AS edits(target, replacement, needle) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.date_adopted_gift_from_success(uuid, uuid);
DROP FUNCTION private.lock_undated_adopted_gift_entity(uuid, uuid);

COMMIT;
