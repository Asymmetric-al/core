-- AL-2681: reviewed gift commands and identified refund evidence.
-- Down (disposable rehearsal): execute this transaction with all undo constants true.
-- On a data-bearing release, repair forward. Historical commands and entries are retained.
BEGIN;
SET LOCAL lock_timeout='5s';

-- Both callers use the installed reservation logic, including reviewed events
-- on trains that have them. A correction needs the signed margin at its proposed
-- total; refund admission uses the nonnegative room on the original collection.
DO $capacity$
DECLARE
  undo constant boolean := false;
  original_routine constant regprocedure := 'private.available_dispute_cents(uuid,uuid,text,text,uuid)'::regprocedure;
  delegate constant text := $sql$
 SELECT greatest(0::bigint,m.cents) FROM private.dispute_cash_margin(
   p_tenant,p_donation,p_dispute,p_refund,p_attempt,NULL) AS m(cents) WHERE m.cents IS NOT NULL
$sql$;
  installed text;
  body text;
  change record;
  before_text text;
  after_text text;
BEGIN
  SELECT prosrc INTO STRICT installed FROM pg_proc WHERE oid=original_routine;
  IF undo THEN
    IF installed<>delegate THEN RAISE EXCEPTION 'Unexpected available_dispute_cents delegate'; END IF;
    SELECT prosrc INTO STRICT body FROM pg_proc
      WHERE oid='private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)'::regprocedure;
  ELSE
    body:=installed;
  END IF;
  FOR change IN SELECT * FROM (VALUES
    (1, ' ELSE greatest(0,least(', ' ELSE (coalesce(p_posted_total,least('),
    (2, 'g.donation_id=p_donation),d.amount))', 'g.donation_id=p_donation),d.amount)))'),
    (3, $old$AND f.refund_id=ra.provider_reference_id AND f.state IN ('pending','confirmed'))) a$old$,
        $new$AND f.refund_id=ra.provider_reference_id AND (f.state IN ('pending','confirmed')
          OR (f.state='failed' AND f.amount=ra.requested_amount AND f.currency=d.currency
              AND f.account=d.provider_account_ref AND f.livemode=d.livemode)))) a$new$)
  ) edits(step,original,replacement) ORDER BY CASE WHEN undo THEN -step ELSE step END LOOP
    before_text:=CASE WHEN undo THEN change.replacement ELSE change.original END;
    after_text:=CASE WHEN undo THEN change.original ELSE change.replacement END;
    IF strpos(body,before_text)=0 OR strpos(substr(body,strpos(body,before_text)+length(before_text)),before_text)>0 THEN
      RAISE EXCEPTION 'Unexpected cash margin definition at edit %',change.step;
    END IF;
    body:=replace(body,before_text,after_text);
  END LOOP;
  IF undo THEN
    EXECUTE replace(pg_get_functiondef(original_routine),installed,body);
    DROP FUNCTION private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint);
  ELSE
    EXECUTE format($ddl$CREATE FUNCTION private.dispute_cash_margin(p_tenant uuid,p_donation uuid,p_dispute text,
      p_refund text,p_attempt uuid,p_posted_total bigint) RETURNS bigint LANGUAGE sql VOLATILE PARALLEL UNSAFE
      SECURITY INVOKER SET search_path='' AS %L$ddl$, body);
    REVOKE ALL ON FUNCTION private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint) FROM PUBLIC,anon,authenticated,service_role;
    GRANT EXECUTE ON FUNCTION private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint) TO tenant_guard;
    EXECUTE replace(pg_get_functiondef(original_routine),installed,delegate);
  END IF;
END $capacity$;

DO $patch$
DECLARE
  undo constant boolean := false;
  patch record;
  definition text;
  before_text text;
  after_text text;
BEGIN
  FOR patch IN
    SELECT * FROM (VALUES
      (1, 'private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)'::regprocedure,
       $old$      delta := next_total-fee_remaining-designated;$old$,
       $new$      IF gift.donation_id IS NOT NULL AND next_total<fee_remaining+designated
         AND private.dispute_cash_margin(ctx.tenant_id,gift.donation_id,NULL,NULL,NULL,next_total)<0 THEN
        RAISE EXCEPTION 'The corrected gift must cover its active reservations.' USING ERRCODE='22023';
      END IF;
      delta := next_total-fee_remaining-designated;$new$),
      (2, 'private.reserve_posted_refund(tenant_guard.command_context,uuid,bigint,jsonb,uuid,text,integer)'::regprocedure,
       $old$ OR binding NOT IN ('active','restricted')$old$,
       $new$ OR intake.livemode IS DISTINCT FROM false OR binding NOT IN ('active','restricted')$new$),
      (3, 'private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)'::regprocedure,
       $old$ IF gift IS NULL THEN
   -- The worker may see the signed refund before the staff call has its ID.$old$,
       $new$ IF status IN ('failed','canceled') AND r.state IS DISTINCT FROM 'confirmed' AND r.state IS DISTINCT FROM 'failed'
    AND EXISTS (SELECT 1 FROM public.contribution_refund_attempts a
      WHERE a.tenant_id=p_tenant AND a.donation_id=p_donation AND a.state='claimed'
        AND a.provider_reference_id IS NULL AND a.requested_amount=amount) THEN
   RETURN 'waiting_for_payment';
 END IF;
 IF gift IS NULL THEN
   -- The worker may see the signed refund before the staff call has its ID.$new$),
      (4, 'private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)'::regprocedure,
       $old$ IF delta=0 THEN RETURN 'failed'; END IF;$old$,
       $new$ IF delta=0 THEN
   -- A first failure has no ledger debit to reverse. Only undo a header amount
   -- identified by both its listed refund ID and its finalized staff attempt.
   IF refund=ANY(d.stripe_refund_ids) AND d.refund_amount>=amount AND EXISTS (
     SELECT 1 FROM public.contribution_refund_attempts a
      WHERE a.tenant_id=p_tenant AND a.donation_id=p_donation AND a.provider_reference_id=refund
        AND a.requested_amount=amount AND a.state='finalized'
        AND a.provider_outcome->>'status' IN ('succeeded','local_update_failed')
   ) THEN
     SELECT coalesce(sum(f.amount),0) INTO total
       FROM private.gift_refunds f WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.state='confirmed';
     total:=greatest(total,d.refund_amount-amount);
     UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END,
       status=CASE WHEN v.intake_format<>'line_based' AND v.status='refunded' THEN 'completed' ELSE v.status END
       WHERE v.tenant_id=p_tenant AND v.id=p_donation;
     IF gift IS NULL THEN
       UPDATE public.staged_gifts s SET status='needs_review',review_reason='Refund failed after confirmation'
         WHERE s.tenant_id=p_tenant AND s.id=stage AND s.status='refunded';
     END IF;
   END IF;
   RETURN 'failed';
 END IF;$new$)
    ) changes(step, routine, original, replacement)
    ORDER BY CASE WHEN undo THEN -step ELSE step END
  LOOP
    definition := pg_catalog.pg_get_functiondef(patch.routine);
    before_text := CASE WHEN undo THEN patch.replacement ELSE patch.original END;
    after_text := CASE WHEN undo THEN patch.original ELSE patch.replacement END;
    IF strpos(definition,before_text)=0 OR
       strpos(substr(definition,strpos(definition,before_text)+length(before_text)),before_text)>0 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %',patch.routine,patch.step;
    END IF;
    EXECUTE replace(definition,before_text,after_text);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  undo constant boolean := false;
  patch record;
  definition text;
  before_text text;
  after_text text;
BEGIN
  FOR patch IN
    SELECT * FROM (VALUES
      (1, 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$  v_required boolean;$old$,
       $new$  v_required boolean;
  reviewed integer;$new$),
      (2, 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN$old$,
       $new$  IF p_proposal ? 'reviewedRevision' THEN
    IF jsonb_typeof(p_proposal->'reviewedRevision') <> 'number'
       OR (p_proposal->>'reviewedRevision') !~ '^[0-9]{1,10}$'
       OR (p_proposal->>'reviewedRevision')::numeric > 2147483647 THEN
      RAISE EXCEPTION 'Invalid reviewed gift revision.' USING ERRCODE='22023';
    END IF;
    reviewed := (p_proposal->>'reviewedRevision')::integer;
    p_proposal := p_proposal - 'reviewedRevision';
  END IF;
  IF NOT p_direct THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_ctx.tenant_id::text||p_key::text,26817));
  END IF;
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN$new$),
      (3, 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$r.payload,r.reason INTO v_req$old$,
       $new$r.payload,r.reason,r.expected_revision INTO v_req$new$),
      (4, 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$      IF (v_req.posted_gift_id$old$,
       $new$      IF (reviewed IS NOT NULL AND reviewed::text IS DISTINCT FROM v_req.expected_revision) OR (v_req.posted_gift_id$new$),
      (5, 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,requester_assignment_id,$old$,
       $new$  IF reviewed IS NULL THEN
    RAISE EXCEPTION 'Review the gift revision.' USING ERRCODE='22023';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift_id::text,2681));
  IF reviewed IS DISTINCT FROM private.posted_action_revision(v_ctx.tenant_id,p_gift_id) THEN
    RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001';
  END IF;
  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,requester_assignment_id,$new$),
      (6, 'tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$'decision_pending','api',private.posted_action_revision(v_ctx.tenant_id,p_gift_id)::text$old$,
       $new$'decision_pending','api',reviewed::text$new$),
      (7, 'tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean)'::regprocedure,
       $old$ IF required AND p_revision IS NOT NULL THEN$old$,
       $new$ IF p_revision IS NULL OR p_revision < 0 THEN
   RAISE EXCEPTION 'Review the gift revision.' USING ERRCODE='22023';
 END IF;
 IF required THEN$new$),
      (8, 'tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean)'::regprocedure,
       $old$p_gift_id,p_action,p_proposal,reason,true,p_command,false$old$,
       $new$p_gift_id,p_action,p_proposal||jsonb_build_object('reviewedRevision',p_revision),reason,true,p_command,false$new$),
      (9, 'tenant_guard.apply_posted_gift_item(uuid,uuid,uuid,text,jsonb,integer,text,boolean)'::regprocedure,
       $old$result:=tenant_guard.correct_posted_gift(p_tenant_id,p_gift_id,coalesce(p_revision,private.posted_action_revision(p_tenant_id,p_gift_id)),p_command$old$,
       $new$result:=tenant_guard.correct_posted_gift(p_tenant_id,p_gift_id,p_revision,p_command$new$)
    ) changes(step, routine, original, replacement)
    ORDER BY CASE WHEN undo THEN -step ELSE step END
  LOOP
    definition := pg_catalog.pg_get_functiondef(patch.routine);
    before_text := CASE WHEN undo THEN patch.replacement ELSE patch.original END;
    after_text := CASE WHEN undo THEN patch.original ELSE patch.replacement END;
    IF strpos(definition,before_text)=0 OR
       strpos(substr(definition,strpos(definition,before_text)+length(before_text)),before_text)>0 THEN
      RAISE EXCEPTION 'Unexpected definition of % at edit %',patch.routine,patch.step;
    END IF;
    EXECUTE replace(definition,before_text,after_text);
  END LOOP;
END $patch$;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
