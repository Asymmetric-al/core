-- LOCK-REVIEWED: issue=AL-2671 The DO blocks replace two functions. The new text of the staff decision locks one intake in public.donations when it is called. The blocks themselves read and lock no table.
-- AL-2671 FR-121. Staff can adopt a collected payment from the provider's
-- listing before its payment event arrives. When the listing gives no payment
-- time, the adopted gift has no date and waits for finance. The payment's own
-- signed success could arrive later: the payment reducer accepted and sealed it,
-- but passed over the gift that already existed, so the gift stayed undated for
-- good.
--
-- private.date_adopted_gift_from_success now binds that success to that gift. The
-- gift takes the event's reference and its payment time, from
-- private.staged_gift_paid_at, the rule every other gift follows. The triggers of
-- 20270257020000 then give it its date in the issuer's tax time zone and copy the
-- date to the intake. Without a zone the gift keeps the payment time and is dated
-- when the zone is set.
--
-- The function takes the intake and, for the audit row, the member of staff whose
-- decision led to the bind. It reads the organization from the guard's context
-- and finds the event itself. It binds only when:
--   - the reducer sealed a payment_intent.succeeded as this intake's success, and
--     the event, the seal, the intake, the decision and the gift agree on every
--     account, mode, payment, amount and currency they hold;
--   - finance adopted the gift from a comparison case, with no event behind it;
--   - the gift is not posted. It is under review, or closed because its money went
--     back, and it has no event, no payment time and no date;
--   - no open case says that events contradict each other about this payment.
-- It writes one audit row with record ids, the payment time, the date and the
-- zone: no amount, name or payload. Status, holds, lines, donor, decision and
-- case stay as they are, and nothing posts. It is a definer because the guard may
-- not update the two columns, and should not: this is the one case that needs it.
--
-- Two commands call it, so the order of events does not matter:
--   - the payment reducer, when it seals a success and the gift already exists. A
--     gift that a refund or a lost dispute closed takes its date then too, and has
--     it if the refund fails or the dispute is won;
--   - tenant_guard.resolve_parked_provider_work, when finance closes a
--     payment_contradiction case. An open case only pauses the date. With two open
--     cases the last one to close releases it.
--
-- private.lock_undated_adopted_gift_entity keeps one lock order. Setting a tax
-- time zone locks the legal entity, then the intakes of the gifts that wait for
-- it. Dating a gift locks the intake, then the legal entity. Both commands
-- therefore take the legal entity first when the gift has no date yet, and then
-- the intake. A refund or a dispute also takes the intake before the gift.
--
-- A success that the reducer sealed before this file: this file changes no row and
-- does not look for those gifts, and a redelivery, a repeat of an old decision or
-- a reopened gift does not read the success again. But when finance closes a
-- contradiction after this file, that is a new decision about this one payment.
-- It dismisses the evidence against the sealed success, so the gift takes that
-- success, whenever it was sealed. The gift still waits for finance to approve it.
-- Every other such gift stays undated, on hold for finance.
--
-- No row changes and no table is locked: function DDL locks catalog objects only.
-- The running release calls both commands with the same arguments and gets the same
-- answers, so the order of this file and the apps does not matter.
-- Recovery. This file runs in one transaction. A second run fails at its first
-- CREATE, private.lock_undated_adopted_gift_entity (42723). This file has
-- committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.date_adopted_gift_from_success(uuid,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357366406.
-- Down: rollback_20270357366406_al2671_adopted_gift_late_success.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE FUNCTION private.lock_undated_adopted_gift_entity(p_tenant_id uuid, p_donation_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT true
    FROM public.legal_entities AS le
    JOIN public.staged_gifts AS s ON s.tenant_id = le.tenant_id AND s.legal_entity_id = le.id
   WHERE s.tenant_id = p_tenant_id
     AND s.donation_id = p_donation_id
     AND s.intake_format = 'line_based'
     AND s.paid_at IS NULL
     AND s.gift_date IS NULL
     FOR SHARE OF le;
$$;
REVOKE ALL ON FUNCTION private.lock_undated_adopted_gift_entity(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.lock_undated_adopted_gift_entity(uuid, uuid) TO tenant_guard;

CREATE FUNCTION private.date_adopted_gift_from_success(p_donation_id uuid, p_actor_id uuid)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
  WITH dated AS (
    UPDATE public.staged_gifts AS s
       SET stripe_event_id = e.stripe_event_id,
           paid_at = private.staged_gift_paid_at(
             s.tenant_id, s.donation_id, e.stripe_event_id, s.stripe_payment_intent_id)
      FROM public.payment_observations AS o
      JOIN public.stripe_connect_events AS e
        ON e.tenant_id = o.tenant_id
       AND e.id = o.event_id
       AND e.provider_account_id = o.provider_account_ref
       AND e.livemode = o.livemode
      JOIN public.donations AS d
        ON d.tenant_id = o.tenant_id
       AND d.id = o.donation_id
       AND d.provider_account_ref = o.provider_account_ref
       AND d.livemode = o.livemode
       AND d.stripe_payment_intent_id = o.payment_object_id
       AND d.amount = o.amount
       AND d.currency = o.currency
      JOIN public.parked_provider_resolutions AS r
        ON r.tenant_id = o.tenant_id
       AND r.donation_id = o.donation_id
       AND r.provider_account_ref = o.provider_account_ref
       AND r.livemode = o.livemode
       AND r.payment_object_id = o.payment_object_id
     WHERE s.tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid
       AND s.donation_id = p_donation_id
       AND o.tenant_id = s.tenant_id
       AND o.donation_id = s.donation_id
       AND o.effect_kind = 'succeeded'
       AND e.event_type = 'payment_intent.succeeded'
       AND r.item_kind = 'event_case'
       AND r.outcome = 'adopted'
       AND r.evidence_event_id IS NULL
       AND s.stripe_payment_intent_id = o.payment_object_id
       AND s.amount = o.amount
       AND s.currency = o.currency
       AND s.intake_format = 'line_based'
       AND s.status IN ('needs_review', 'refunded', 'voided')
       AND s.stripe_event_id IS NULL
       AND s.paid_at IS NULL
       AND s.gift_date IS NULL
       AND EXISTS (
         SELECT 1
           FROM public.staged_gift_holds AS h
          WHERE h.tenant_id = s.tenant_id
            AND h.donation_id = s.donation_id
            AND h.staged_gift_id = s.id
            AND h.reason = 'provider_adoption_review'
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.posted_gifts AS p
          WHERE p.tenant_id = s.tenant_id
            AND (p.donation_id = s.donation_id OR p.staged_gift_id = s.id)
       )
       AND NOT EXISTS (
         SELECT 1
           FROM public.payment_event_cases AS c
          WHERE c.tenant_id = s.tenant_id
            AND c.payment_object_id = s.stripe_payment_intent_id
            AND c.kind = 'payment_contradiction'
            AND c.resolved_at IS NULL
            AND (o.provider_account_ref, o.livemode) = (
              SELECT disputed.provider_account_id, disputed.livemode
                FROM public.stripe_connect_events AS disputed
               WHERE disputed.tenant_id = c.tenant_id AND disputed.id = c.event_id
            )
       )
    RETURNING s.tenant_id, s.id, s.donation_id, s.stripe_event_id, s.paid_at, s.gift_date,
              s.gift_date_time_zone, r.item_id AS case_id, e.id AS event_id
  )
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  SELECT dated.tenant_id,
         p_actor_id,
         'adopted_gift_payment_time_recorded',
         'staged_gift',
         dated.id::text,
         pg_catalog.jsonb_build_object(
           'donation_id', dated.donation_id,
           'case_id', dated.case_id,
           'event_id', dated.event_id,
           'stripe_event_id', dated.stripe_event_id,
           'paid_at', dated.paid_at,
           'gift_date', dated.gift_date,
           'gift_date_time_zone', dated.gift_date_time_zone
         )
    FROM dated;
$$;
REVOKE ALL ON FUNCTION private.date_adopted_gift_from_success(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.date_adopted_gift_from_success(uuid, uuid) TO tenant_guard;

-- The reducer takes the legal entity before the intake, and binds the success
-- where it used to pass over a gift that already existed.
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
  ) AS edits(target, needle, replacement) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- A contradiction can predate the transfer. Keep v_source for the case and
-- its answer. The adoption identifies the intake to lock and date, even when
-- the case still names the original intake. Take the legal entity first.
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
  ) AS edits(target, needle, replacement) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
