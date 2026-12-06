-- Connected disputes. Apply before deploying the worker. The event index takes
-- SHARE on stripe_connect_events; the hold check takes ACCESS EXCLUSIVE on
-- staged_gift_holds and the dispute ID check takes ACCESS EXCLUSIVE on gift_disputes.
-- Foreign keys lock tenants, donations, stripe_connect_events
-- and gift_receipt_facts in SHARE ROW EXCLUSIVE mode. Triggers take SHARE ROW EXCLUSIVE on posted_gifts,
-- staged_gifts and contribution_refund_attempts. Each lock waits at most 5s.
-- Runtime takes the event lock, then delivery, intake and stage locks. The intake
-- serializes reservations; the gift advisory lock serializes entries and facts.
-- Probe: SELECT to_regprocedure('public.reduce_deferred_dispute(uuid,integer)');
-- Down: run rollback_20270102010000_wp8c2_disputes.sql. It stops admission to
-- the dispute drain and keeps all evidence, reservations and posting/refund guards.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE IF NOT EXISTS public.gift_disputes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
 donation_id uuid NOT NULL,
 provider_account_ref text NOT NULL, livemode boolean NOT NULL,
 payment_intent_id text NOT NULL, dispute_id text NOT NULL,
 amount_cents bigint NOT NULL CHECK(amount_cents>0), currency text NOT NULL,
 status text NOT NULL CHECK(status IN ('warning','closed','open','lost','won')),
 reserved_cents bigint GENERATED ALWAYS AS (CASE WHEN status='open' THEN amount_cents ELSE 0::bigint END) STORED NOT NULL,
 loss_posted boolean NOT NULL DEFAULT false,
 reinstates_void_id uuid, reinstatement_fact_id uuid,
 FOREIGN KEY(tenant_id,reinstates_void_id) REFERENCES public.gift_receipt_facts(tenant_id,id),
 FOREIGN KEY(tenant_id,reinstatement_fact_id) REFERENCES public.gift_receipt_facts(tenant_id,id) DEFERRABLE INITIALLY DEFERRED,
 last_event_id uuid NOT NULL, observed_at timestamptz NOT NULL,
 UNIQUE(provider_account_ref,livemode,dispute_id),
 FOREIGN KEY(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id)
 REFERENCES public.donations(tenant_id,id,provider_account_ref,livemode,stripe_payment_intent_id) ON DELETE RESTRICT,
 FOREIGN KEY(tenant_id,last_event_id,provider_account_ref,livemode)
 REFERENCES public.stripe_connect_events(tenant_id,id,provider_account_id,livemode) ON DELETE RESTRICT
);
ALTER TABLE public.gift_disputes DROP CONSTRAINT IF EXISTS gift_disputes_dispute_id_check,
 ADD CONSTRAINT gift_disputes_dispute_id_check CHECK(dispute_id ~ '^(dp|du)_[A-Za-z0-9]+$') NOT VALID;
ALTER TABLE public.gift_disputes VALIDATE CONSTRAINT gift_disputes_dispute_id_check;
CREATE INDEX IF NOT EXISTS gift_disputes_by_intake ON public.gift_disputes(tenant_id,donation_id);
CREATE INDEX IF NOT EXISTS stripe_connect_events_dispute_due ON public.stripe_connect_events(next_attempt_at,received_at,id)
 WHERE processing_status='deferred' AND event_type LIKE 'charge.dispute.%';
ALTER TABLE public.gift_disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_disputes FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_isolation ON public.gift_disputes;
CREATE POLICY tenant_guard_isolation ON public.gift_disputes FOR ALL TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id())) WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
DROP POLICY IF EXISTS finance_reads_disputes ON public.gift_disputes;
CREATE POLICY finance_reads_disputes ON public.gift_disputes FOR SELECT TO authenticated
 USING(tenant_id=(SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
   AND ((SELECT authz.assignment_is('staff',ARRAY['finance']::authz.staff_role[])) OR (SELECT authz.assignment_is_tenant_admin())));
REVOKE ALL ON public.gift_disputes FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT(id,tenant_id,donation_id,amount_cents,currency,status,reserved_cents,observed_at) ON public.gift_disputes TO authenticated;
GRANT UPDATE(description) ON public.mission_control_tasks TO tenant_guard;
GRANT SELECT(stripe_refund_ids) ON public.donations TO tenant_guard;
GRANT SELECT(requested_amount,provider_reference_id) ON public.contribution_refund_attempts TO tenant_guard;
GRANT SELECT ON public.gift_disputes TO service_role,tenant_guard;
GRANT INSERT ON public.gift_disputes TO tenant_guard;
GRANT UPDATE(status,loss_posted,last_event_id,observed_at,reinstates_void_id,reinstatement_fact_id) ON public.gift_disputes TO tenant_guard;

ALTER TABLE public.staged_gift_holds DROP CONSTRAINT staged_gift_holds_reason_check,
 ADD CONSTRAINT staged_gift_holds_reason_check CHECK(reason IN ('name_mismatch','possible_duplicate','restricted_worker',
 'large_gift','threshold_currency_unknown','auto_post_failed','dispute_review')) NOT VALID;
ALTER TABLE public.staged_gift_holds VALIDATE CONSTRAINT staged_gift_holds_reason_check;

-- Callers hold the intake FOR NO KEY UPDATE. Take the smaller of the collected
-- balance and the current ledger balance before subtracting open reservations.
CREATE OR REPLACE FUNCTION private.available_dispute_cents(
 p_tenant uuid,p_donation uuid,p_dispute text,p_refund text,p_attempt uuid
) RETURNS bigint LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT greatest(0,least(
   d.amount-greatest(coalesce(d.refund_amount,0),coalesce(r.confirmed,0)+coalesce(a.recorded,0))-coalesce(q.lost,0),
   coalesce((SELECT g.amount+coalesce((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
       WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id),0)
     FROM public.posted_gifts g WHERE g.tenant_id=p_tenant AND g.donation_id=p_donation),d.amount))
   -coalesce(r.pending,0)-coalesce(q.reserved,0)-coalesce(a.claimed,0))::bigint
 FROM public.donations d
 CROSS JOIN LATERAL (SELECT sum(f.amount) FILTER(WHERE f.state='confirmed' OR seen.in_donation) AS confirmed,
     sum(f.amount) FILTER(WHERE f.state='pending' AND NOT seen.in_donation AND f.refund_id IS DISTINCT FROM p_refund) AS pending
   FROM private.gift_refunds f
   -- A late pending event can describe a refund already applied to the donation.
   CROSS JOIN LATERAL (SELECT (f.state='pending' AND d.refund_amount>0 AND f.refund_id=ANY(d.stripe_refund_ids)
     AND EXISTS(SELECT 1 FROM public.contribution_refund_attempts ra
       WHERE ra.tenant_id=f.tenant_id AND ra.donation_id=f.donation_id AND ra.provider_reference_id=f.refund_id
         AND ra.requested_amount=f.amount AND ra.provider_outcome->>'status'='local_update_failed')) IS TRUE AS in_donation) seen
   WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id) r
 CROSS JOIN LATERAL (SELECT sum(c.amount_cents) FILTER(WHERE c.status='lost') AS lost,
     sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute) AS reserved
   FROM public.gift_disputes c WHERE c.tenant_id=d.tenant_id AND c.donation_id=d.id) q
 -- A successful provider refund can fail before or after the donation update.
 -- Only credit overlap with its aggregate for the same recorded refund ID.
 CROSS JOIN LATERAL (SELECT sum(ra.requested_amount) FILTER (WHERE NOT reflected.in_donation) AS claimed,
     sum(ra.requested_amount) FILTER (WHERE reflected.in_donation) AS recorded
    FROM public.contribution_refund_attempts ra
    CROSS JOIN LATERAL (SELECT (ra.provider_outcome->>'status'='local_update_failed'
      AND ra.provider_reference_id=ANY(d.stripe_refund_ids) AND d.refund_amount>0) IS TRUE AS in_donation) reflected
    WHERE ra.tenant_id=d.tenant_id AND ra.donation_id=d.id AND ra.id IS DISTINCT FROM p_attempt
      AND (p_refund IS NULL OR ra.provider_reference_id IS DISTINCT FROM p_refund)
      AND (ra.state='claimed' OR ra.provider_outcome->>'status' IN ('pending','requires_action','local_update_failed'))
      AND NOT EXISTS(SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id
        AND f.refund_id=ra.provider_reference_id AND f.state IN ('pending','confirmed'))) a
 WHERE d.tenant_id=p_tenant AND d.id=p_donation
$$;
REVOKE ALL ON FUNCTION private.available_dispute_cents(uuid,uuid,text,text,uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.available_dispute_cents(uuid,uuid,text,text,uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.check_dispute_refund_claim() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF NEW.state<>'claimed' AND COALESCE(NEW.provider_outcome->>'status','') NOT IN ('pending','requires_action','local_update_failed') THEN
   RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' THEN
   -- Finalization, lease advancement and recovery notes normally retain or reduce
   -- the original claim. They hold the attempt and need no second intake lock.
   IF NEW.tenant_id=OLD.tenant_id AND NEW.donation_id=OLD.donation_id
     AND NEW.requested_amount<=OLD.requested_amount
     AND (OLD.provider_reference_id IS NULL OR OLD.provider_reference_id IS NOT DISTINCT FROM NEW.provider_reference_id)
     AND (OLD.state='claimed' OR OLD.provider_outcome->>'status' IN ('pending','requires_action')
       OR (OLD.provider_outcome->>'status'='local_update_failed' AND NEW.provider_outcome->>'status'='local_update_failed')) THEN
     RETURN NEW;
   END IF;
   -- An increase must serialize with the intake. Never wait with the attempt
   -- locked behind a concurrent intake-first claimant; let the update retry.
   PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
     AND d.intake_format='line_based' FOR NO KEY UPDATE NOWAIT;
 ELSE
   PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id
     AND d.intake_format='line_based' FOR NO KEY UPDATE;
 END IF;
 IF FOUND AND EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=NEW.tenant_id AND c.donation_id=NEW.donation_id AND c.status IN ('open','lost'))
   AND NEW.requested_amount>private.available_dispute_cents(NEW.tenant_id,NEW.donation_id,NULL,NEW.provider_reference_id,NEW.id) THEN
   RAISE EXCEPTION 'Refund exceeds the unreserved balance.' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.check_dispute_refund_claim() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE OR REPLACE TRIGGER refund_claim_checks_disputes BEFORE INSERT OR UPDATE ON public.contribution_refund_attempts
 FOR EACH ROW EXECUTE FUNCTION private.check_dispute_refund_claim();

CREATE OR REPLACE FUNCTION private.block_disputed_posting() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM d.id FROM public.donations d WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id FOR NO KEY UPDATE;
 IF EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=NEW.tenant_id AND c.donation_id=NEW.donation_id AND c.status='open') THEN
   RAISE EXCEPTION 'Posting waits for the open dispute.' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.block_disputed_posting() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
DO $trigger$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.posted_gifts'::regclass AND tgname='posted_gifts_check_disputes') THEN
   CREATE TRIGGER posted_gifts_check_disputes BEFORE INSERT ON public.posted_gifts
 FOR EACH ROW WHEN (NEW.donation_id IS NOT NULL) EXECUTE FUNCTION private.block_disputed_posting();
 END IF;
END $trigger$;

-- Append the next version from the previous receipt's frozen identity. Signed
-- financial events and authorized staff corrections select their own ledger
-- entries and supply the resulting amounts to this common successor writer.
CREATE OR REPLACE FUNCTION private.append_posted_gift_successor(
 p_prior public.gift_receipt_facts,p_id uuid,p_reason text,p_total bigint,p_deductible bigint,p_lines jsonb)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 INSERT INTO public.gift_receipt_facts(id,tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,
   fact_reason,donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
   total_amount_cents,tax_deductible_amount_cents,lines_snapshot)
 VALUES(p_id,p_prior.tenant_id,p_prior.posted_gift_id,p_prior.legal_entity_id,p_prior.donor_id,p_prior.receipt_number,p_prior.facts_version+1,
   p_reason,p_prior.donor_legal_name,p_prior.donor_address,p_prior.issuer_legal_name,p_prior.issuer_country_code,
   p_prior.issuer_tax_id,p_prior.currency,p_prior.gift_date,p_total,p_deductible,p_lines)
$$;
REVOKE ALL ON FUNCTION private.append_posted_gift_successor(public.gift_receipt_facts,uuid,text,bigint,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.append_posted_gift_successor(public.gift_receipt_facts,uuid,text,bigint,bigint,jsonb) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.append_posted_gift_successor(p_gift uuid, p_revision integer, p_command uuid, p_action text, p_proposal jsonb, p_reason text, p_confirmed boolean)
 RETURNS uuid
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
  gift public.posted_gifts%ROWTYPE;
  state private.posted_gift_revision_state%ROWTYPE;
  prior public.gift_receipt_facts%ROWTYPE;
  replay public.posted_gift_successors%ROWTYPE;
  line private.posted_gift_current_lines%ROWTYPE;
  target public.funds%ROWTYPE;
  successor uuid;
  digest bytea;
  reason text;
  designated bigint;
  delta bigint := 0;
  label text;
  anonymous boolean;
  next_lines jsonb;
  next_total bigint;
BEGIN
  IF authz.request_tenant_id() IS NULL OR authz.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select a staff assignment.' USING ERRCODE='42501';
  END IF;
  ctx := tenant_guard.begin_human_command(authz.request_tenant_id(),'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(ctx,'contributions.apply_corrections');
  reason := private.confirm_contribution_change(p_reason,p_confirmed);
  SELECT g.* INTO gift FROM public.posted_gifts g WHERE g.tenant_id=ctx.tenant_id AND g.id=p_gift;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  IF p_command IS NULL OR p_revision IS NULL OR p_revision < 0 OR pg_catalog.jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid correction request.' USING ERRCODE='22023';
  END IF;
  IF gift.donation_id IS NOT NULL THEN
    PERFORM 1 FROM public.donations d WHERE d.tenant_id=ctx.tenant_id AND d.id=gift.donation_id FOR NO KEY UPDATE;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_gift::text,2681));
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN
    label := pg_catalog.btrim(p_proposal->>'designation', E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF');
    p_proposal := pg_catalog.jsonb_set(p_proposal,'{designation}',pg_catalog.to_jsonb(label));
  END IF;
  digest := pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(p_revision,p_action,p_proposal,reason,ctx.actor_id,ctx.assignment_id)::text,'UTF8'));
  SELECT s.* INTO replay FROM public.posted_gift_successors s
   WHERE s.tenant_id=ctx.tenant_id AND s.posted_gift_id=p_gift AND s.command_id=p_command;
  IF FOUND THEN
    IF replay.command_digest<>digest THEN
      RAISE EXCEPTION 'Command already used for a different correction.' USING ERRCODE='23505';
    END IF;
    RETURN replay.id;
  END IF;
  SELECT s.* INTO STRICT state FROM private.posted_gift_revision_state s WHERE s.tenant_id=ctx.tenant_id AND s.posted_gift_id=p_gift;
  IF p_revision<>state.revision THEN RAISE EXCEPTION 'Gift revision changed.' USING ERRCODE='40001'; END IF;
  IF state.is_void THEN RAISE EXCEPTION 'Gift already voided.' USING ERRCODE='55000'; END IF;
  SELECT f.* INTO prior FROM public.gift_receipt_facts f WHERE f.tenant_id=ctx.tenant_id AND f.posted_gift_id=p_gift
   ORDER BY f.facts_version DESC LIMIT 1;
  IF gift.receipt_eligibility='eligible' AND prior.id IS NULL THEN
    RAISE EXCEPTION 'Initial receipt facts missing.' USING ERRCODE='55000';
  END IF;
  SELECT pg_catalog.sum(v.effective_amount_cents) INTO STRICT designated FROM private.posted_gift_current_lines v
   WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift;
  IF designated IS NULL THEN RAISE EXCEPTION 'Missing allocation.' USING ERRCODE='55000'; END IF;

  IF p_action IN ('fund_correction','designation_correction') THEN
    BEGIN
      SELECT v.* INTO STRICT line FROM private.posted_gift_current_lines v
       WHERE v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
         AND (NOT p_proposal ? 'lineId' OR v.posted_gift_line_id=(p_proposal->>'lineId')::uuid);
    EXCEPTION WHEN no_data_found OR too_many_rows OR invalid_text_representation THEN
      RAISE EXCEPTION 'Select one allocation of this gift.' USING ERRCODE='22023';
    END;
  END IF;
  CASE p_action
    WHEN 'amount_correction' THEN
      IF (p_proposal - 'amountCents'='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number'
          AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid corrected amount.' USING ERRCODE='22023';
      END IF;
      next_total := (p_proposal->>'amountCents')::bigint;
      IF next_total<=gift.fee_cover_amount_cents OR designated=0 THEN
        RAISE EXCEPTION 'A correction needs positive designated money.' USING ERRCODE='22023';
      END IF;
      delta := next_total-gift.fee_cover_amount_cents-designated;
    WHEN 'fund_correction' THEN
      IF (p_proposal - ARRAY['fundId','lineId']='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'fundId')='string') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid fund transfer.' USING ERRCODE='22023';
      END IF;
      SELECT f.* INTO target FROM public.funds f WHERE f.tenant_id=ctx.tenant_id AND f.id=(p_proposal->>'fundId')::uuid
       AND f.legal_entity_id=gift.legal_entity_id AND f.currency=gift.currency AND f.is_active AND NOT f.is_reserved_fee_cover FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'Fund not available.' USING ERRCODE='P0002'; END IF;
      IF line.effective_amount_cents=0 OR target.id IS NOT DISTINCT FROM line.fund_id THEN
        RAISE EXCEPTION 'Choose a different fund for a positive allocation.' USING ERRCODE='22023';
      END IF;
    WHEN 'designation_correction' THEN
      IF (p_proposal - ARRAY['designation','lineId']='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string'
          AND pg_catalog.length(label) BETWEEN 1 AND 200) IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid designation.' USING ERRCODE='22023';
      END IF;
    WHEN 'anonymity_correction' THEN
      IF (p_proposal - 'anonymous'='{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'anonymous')='boolean') IS NOT TRUE THEN
        RAISE EXCEPTION 'Invalid anonymity choice.' USING ERRCODE='22023';
      END IF;
      anonymous := (p_proposal->>'anonymous')::boolean;
    WHEN 'imported_void' THEN
      IF gift.posting_kind<>'import' OR p_proposal<>'{}'::jsonb THEN
        RAISE EXCEPTION 'An imported gift is required.' USING ERRCODE='22023';
      END IF;
      SELECT -(gift.amount + COALESCE(pg_catalog.sum(e.amount_delta_cents),0)) INTO delta
        FROM public.posted_gift_entries e
       WHERE e.tenant_id=ctx.tenant_id AND e.posted_gift_id=p_gift;
    ELSE RAISE EXCEPTION 'Unknown correction.' USING ERRCODE='22023';
  END CASE;

  INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,command_digest,
    action,posted_gift_line_id,previous_fund_id,fund_id,designation,is_anonymous,reason,actor_user_id,actor_assignment_id)
  VALUES (ctx.tenant_id,p_gift,state.revision+1,state.successor_id,p_command,digest,p_action,line.posted_gift_line_id,
    CASE WHEN target.id IS NOT NULL THEN line.fund_id END,target.id,label,anonymous,reason,ctx.actor_id,ctx.assignment_id)
  RETURNING id INTO successor;
  IF target.id IS NOT NULL THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    VALUES (ctx.tenant_id,p_gift,line.posted_gift_line_id,gift.legal_entity_id,gift.currency,'correction_delta',
      -line.effective_amount_cents,successor::text||':from',ctx.actor_id,ctx.assignment_id,reason),
      (ctx.tenant_id,p_gift,line.posted_gift_line_id,gift.legal_entity_id,gift.currency,'correction_delta',
       line.effective_amount_cents,successor::text||':to',ctx.actor_id,ctx.assignment_id,reason);
  ELSIF delta<>0 THEN
    INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,legal_entity_id,currency,entry_kind,
      amount_delta_cents,source_key,actor_user_id,actor_assignment_id,entry_reason)
    VALUES (ctx.tenant_id,p_gift,gift.legal_entity_id,gift.currency,'correction_delta',
      delta,successor::text,ctx.actor_id,ctx.assignment_id,reason);
  END IF;

  IF prior.id IS NOT NULL THEN
    SELECT pg_catalog.jsonb_agg(
      (CASE WHEN v.posted_gift_line_id=line.posted_gift_line_id AND target.id IS NOT NULL THEN
        (snapshot - 'restriction_class') || pg_catalog.jsonb_build_object('fund_id',target.id,'missionary_id',v.missionary_id,
          'label',CASE WHEN v.missionary_id IS NULL THEN target.name ELSE private.worker_public_name_for(ctx.tenant_id,v.missionary_id) END)
          || CASE WHEN target.fund_kind='organization' THEN pg_catalog.jsonb_build_object('restriction_class',target.restriction_class) ELSE '{}'::jsonb END
       WHEN v.posted_gift_line_id=line.posted_gift_line_id AND label IS NOT NULL THEN
         snapshot || pg_catalog.jsonb_build_object('label',v.designation)
       ELSE snapshot END) || pg_catalog.jsonb_build_object('amount_cents',CASE WHEN p_action='imported_void' THEN 0
         ELSE COALESCE(v.effective_amount_cents,(snapshot->>'amount_cents')::bigint) END)
       ORDER BY n)
      INTO next_lines FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY item(snapshot,n)
      LEFT JOIN private.posted_gift_current_lines v ON v.tenant_id=ctx.tenant_id AND v.posted_gift_id=p_gift
       AND v.line_number=(snapshot->>'line_number')::integer;
    SELECT pg_catalog.sum((item->>'amount_cents')::bigint) INTO next_total FROM pg_catalog.jsonb_array_elements(next_lines) item;
    PERFORM private.append_posted_gift_successor(prior,pg_catalog.gen_random_uuid(),
      CASE WHEN p_action='imported_void' THEN 'void' ELSE 'correction' END,next_total,
      GREATEST(0::bigint,next_total-(prior.total_amount_cents-prior.tax_deductible_amount_cents)),next_lines);
  END IF;
  INSERT INTO public.audit_logs(tenant_id,user_id,action,resource_type,resource_id,details)
  VALUES(ctx.tenant_id,ctx.actor_id,'posted_gift_corrected','posted_gift',p_gift::text,
    pg_catalog.jsonb_build_object('successor_id',successor,'action',p_action,'revision',state.revision+1));
  RETURN successor;
END $function$;

CREATE OR REPLACE FUNCTION private.book_gift_effect(p_tenant uuid,p_gift uuid,p_donation uuid,p_source text,p_amount bigint,p_named jsonb,p_effect text,p_reinstate boolean)
 RETURNS void
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
 g public.posted_gifts%ROWTYPE; prior public.gift_receipt_facts%ROWTYPE; next_lines jsonb; next_sum bigint;
 next_fact uuid:=pg_catalog.gen_random_uuid(); kind text; source_prefix text; changes jsonb;
BEGIN
 IF p_effect NOT IN ('refund','dispute') OR p_effect IS NULL THEN RAISE EXCEPTION 'Unknown financial effect' USING ERRCODE='22023'; END IF;
 SELECT pg.* INTO STRICT g FROM public.posted_gifts pg WHERE pg.id=p_gift AND pg.tenant_id=p_tenant AND pg.donation_id=p_donation;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(g.id::text,2681));
 SELECT f.* INTO prior FROM public.gift_receipt_facts f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift ORDER BY f.facts_version DESC LIMIT 1;
 kind:=p_effect||CASE WHEN p_reinstate THEN '_reinstatement' ELSE '_reversal' END;
 source_prefix:=p_source||'/';
 IF p_reinstate THEN
   SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id,-e.amount_delta_cents) INTO changes
   FROM public.posted_gift_entries e WHERE e.tenant_id=p_tenant AND e.posted_gift_id=p_gift
     AND e.entry_kind=p_effect||'_reversal' AND e.source_key=source_prefix||e.posted_gift_line_id::text;
 ELSE
   SELECT pg_catalog.jsonb_object_agg(a.line_id,-a.cents) INTO changes
   FROM private.refund_allocations(p_tenant,p_gift,p_amount,p_named) a;
 END IF;
 IF changes IS NULL THEN RAISE EXCEPTION 'Missing payment allocations' USING ERRCODE='55000'; END IF;
 INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,currency,entry_kind,source_key,amount_delta_cents)
 SELECT p_tenant,p_gift,n.key::uuid,g.legal_entity_id,g.currency,kind,source_prefix||n.key,n.value::bigint FROM pg_catalog.jsonb_each_text(changes) n;
 IF g.receipt_eligibility<>'eligible' THEN RETURN; END IF;
 IF prior.id IS NULL THEN RAISE EXCEPTION 'Missing initial receipt' USING ERRCODE='55000'; END IF;
 SELECT pg_catalog.jsonb_agg(s.item||pg_catalog.jsonb_build_object('amount_cents',s.cents) ORDER BY s.n),sum(s.cents)
 INTO next_lines,next_sum FROM (
   SELECT x.item,x.n,(x.item->>'amount_cents')::bigint+COALESCE((changes->>l.id::text)::bigint,0) AS cents
   FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY x(item,n)
   JOIN public.posted_gift_lines l ON l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.line_number=(x.item->>'line_number')::integer
 ) s;
 IF next_sum IS DISTINCT FROM prior.total_amount_cents+(CASE WHEN p_reinstate THEN p_amount ELSE -p_amount END) THEN
   RAISE EXCEPTION 'Unbalanced successor receipt' USING ERRCODE='23514';
 END IF;
 IF p_reinstate AND prior.fact_reason='void' THEN
   IF p_effect='refund' THEN
     UPDATE private.gift_refunds f SET reinstates_void_id=prior.id,reinstatement_fact_id=next_fact
      FROM public.donations d WHERE d.tenant_id=p_tenant AND d.id=p_donation AND f.tenant_id=d.tenant_id
       AND f.donation_id=d.id AND f.account=d.provider_account_ref AND f.livemode=d.livemode AND f.refund_id=p_source;
   ELSE
     UPDATE public.gift_disputes c SET reinstates_void_id=prior.id,reinstatement_fact_id=next_fact
      WHERE c.tenant_id=p_tenant AND c.donation_id=p_donation AND c.dispute_id=p_source AND c.status='won' AND c.loss_posted;
   END IF;
 END IF;
 PERFORM private.append_posted_gift_successor(prior,next_fact,CASE WHEN next_sum=0 THEN 'void' ELSE p_effect END,next_sum,
  GREATEST(0,next_sum-(SELECT initial.total_amount_cents-initial.tax_deductible_amount_cents FROM public.gift_receipt_facts initial
    WHERE initial.tenant_id=p_tenant AND initial.posted_gift_id=p_gift AND initial.facts_version=1)),next_lines);
 INSERT INTO private.refund_receipt_corrections(tenant_id,delivery_id,facts_id)
 SELECT l.tenant_id,l.id,next_fact FROM public.email_send_logs l WHERE l.tenant_id=p_tenant AND l.staged_gift_id=g.staged_gift_id
  AND l.purpose IN ('receipt','updated_receipt') AND l.status IN ('sent','submitting','unknown')
 ORDER BY l.id FOR NO KEY UPDATE OF l NOWAIT;
 -- A late acceptance can settle an unknown record as sent. A lost response can
 -- no longer claim the superseded bytes for another send.
 UPDATE public.email_send_logs l
 SET status=CASE WHEN l.status='pending' THEN 'not_sent' ELSE 'unknown' END,error_code='receipt_superseded'
 WHERE l.tenant_id=p_tenant AND l.id IN (
   SELECT candidate.id FROM public.email_send_logs candidate WHERE candidate.tenant_id=p_tenant
    AND candidate.staged_gift_id=g.staged_gift_id AND candidate.purpose IN ('receipt','updated_receipt')
    AND candidate.status IN ('pending','submitting') ORDER BY candidate.id FOR NO KEY UPDATE SKIP LOCKED);
END $function$;


REVOKE ALL ON FUNCTION private.book_gift_effect(uuid,uuid,uuid,text,bigint,jsonb,text,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.book_gift_effect(uuid,uuid,uuid,text,bigint,jsonb,text,boolean) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.book_gift_refund(p_tenant uuid, p_gift uuid, p_refund private.gift_refunds, p_failed boolean)
 RETURNS void
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
BEGIN
 PERFORM private.book_gift_effect(p_tenant,p_gift,p_refund.donation_id,p_refund.refund_id,p_refund.amount,p_refund.named_lines,'refund',p_failed);
END $function$;

CREATE OR REPLACE FUNCTION private.serialize_receipt_fact_version()
 RETURNS trigger
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  prior public.gift_receipt_facts%ROWTYPE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.posted_gift_id::text, 2681));
  SELECT f.* INTO prior FROM public.gift_receipt_facts f
   WHERE f.tenant_id=NEW.tenant_id AND f.posted_gift_id=NEW.posted_gift_id
   ORDER BY f.facts_version DESC LIMIT 1;
  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN
    RETURN NEW; -- Existing initial inserts retain their unique/ON CONFLICT behavior.
  END IF;
  IF NEW.facts_version <> COALESCE(prior.facts_version,0)+1 THEN
    RAISE EXCEPTION 'Receipt version changed.' USING ERRCODE='40001';
  END IF;
  IF (prior.fact_reason='void' AND NOT (NEW.fact_reason='dispute' AND EXISTS (
    SELECT 1 FROM public.gift_disputes c JOIN public.posted_gifts g ON g.tenant_id=c.tenant_id AND g.donation_id=c.donation_id
      JOIN public.posted_gift_entries e ON e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
     WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.posted_gift_id AND c.status='won'
       AND c.loss_posted AND c.reinstates_void_id=prior.id AND c.reinstatement_fact_id=NEW.id
       AND e.entry_kind='dispute_reinstatement' AND e.source_key=c.dispute_id||'/'||e.posted_gift_line_id::text))
    AND NOT (NEW.fact_reason='refund' AND EXISTS (
    SELECT 1 FROM private.gift_refunds r JOIN public.posted_gifts g
     ON g.tenant_id=r.tenant_id AND g.donation_id=r.donation_id WHERE g.tenant_id=NEW.tenant_id
      AND g.id=NEW.posted_gift_id AND r.state='failed' AND r.posted
      AND r.reinstates_void_id=prior.id AND r.reinstatement_fact_id=NEW.id
      AND EXISTS (SELECT 1 FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
       AND e.entry_kind='refund_reinstatement' AND e.source_key=r.refund_id||'/'||e.posted_gift_line_id::text)))) OR (NEW.fact_reason='void' AND NEW.total_amount_cents<>0) THEN
    RAISE EXCEPTION 'Invalid void receipt revision.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason='worker_restricted' AND (
      prior.id IS NULL OR (NEW.donor_id,NEW.total_amount_cents,NEW.tax_deductible_amount_cents) IS DISTINCT FROM
        (prior.donor_id,prior.total_amount_cents,prior.tax_deductible_amount_cents)
      OR (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY a(l,n))
          IS DISTINCT FROM (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY a(l,n))
  ) THEN
    RAISE EXCEPTION 'A restricted reissue preserves the gift and its money.' USING ERRCODE='23514';
  END IF;
  IF prior.id IS NOT NULL AND (NEW.receipt_number<>prior.receipt_number OR NEW.fact_reason='initial') THEN
    RAISE EXCEPTION 'Invalid successor receipt.' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $function$;


CREATE OR REPLACE FUNCTION private.apply_signed_refund(p_tenant uuid, p_event uuid, p_object jsonb, p_donation uuid, p_pi text)
 RETURNS text
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
 d RECORD; e RECORD; r private.gift_refunds%ROWTYPE; refund text:=p_object->>'id';
 status text:=p_object->>'status'; amount bigint; delta bigint; stage uuid; gift uuid; total bigint; prior_state text;
BEGIN
 SELECT s.provider_account_id,s.livemode,s.event_created_at,s.event_type INTO STRICT e
 FROM public.stripe_connect_events s WHERE s.id=p_event AND s.tenant_id=p_tenant;
 SELECT v.amount,v.currency,v.status,v.refund_amount,v.intake_format INTO STRICT d FROM public.donations v
 WHERE v.tenant_id=p_tenant AND v.id=p_donation AND v.provider_account_ref=e.provider_account_id AND v.livemode=e.livemode
 AND v.stripe_payment_intent_id=p_pi FOR NO KEY UPDATE;
 IF ((e.event_type<>'refund.failed' OR status='failed') AND p_object->>'object'='refund' AND refund ~ '^re_[A-Za-z0-9]+$' AND p_object->>'currency'=d.currency
     AND p_object->>'amount' ~ '^[1-9][0-9]{0,14}$' AND status IN ('pending','requires_action','succeeded','failed','canceled')
     AND (NOT (p_object?'payment_intent') OR p_object->>'payment_intent'=p_pi)
     AND (NOT (p_object?'livemode') OR p_object->'livemode'=pg_catalog.to_jsonb(e.livemode))) IS NOT TRUE THEN
   RETURN 'needs_review';
 END IF;
 amount:=(p_object->>'amount')::bigint;
 SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=p_tenant AND s.donation_id=p_donation;
 SELECT p.id INTO gift FROM public.posted_gifts p WHERE p.tenant_id=p_tenant AND p.donation_id=p_donation;
 IF d.intake_format='line_based' AND stage IS NULL THEN RETURN 'waiting_for_payment'; END IF;
 SELECT f.* INTO r FROM private.gift_refunds f WHERE f.tenant_id=p_tenant AND f.account=e.provider_account_id AND f.livemode=e.livemode AND f.refund_id=refund FOR UPDATE;
 IF FOUND AND (r.donation_id<>p_donation OR r.currency<>d.currency OR r.amount<>amount) THEN RETURN 'needs_review'; END IF;
 IF r.state='failed' OR (r.state='confirmed' AND status NOT IN ('failed','canceled')) THEN RETURN 'already_recorded'; END IF;
 IF status IN ('pending','requires_action','succeeded') AND EXISTS(SELECT 1 FROM public.gift_disputes c
      WHERE c.tenant_id=p_tenant AND c.donation_id=p_donation AND c.status IN ('open','lost'))
    AND amount>private.available_dispute_cents(p_tenant,p_donation,NULL,refund,NULL) THEN RETURN 'needs_review'; END IF;
 prior_state:=r.state;
 IF r.refund_id IS NULL THEN
   INSERT INTO private.gift_refunds(tenant_id,donation_id,account,livemode,refund_id,amount,currency,state,first_event_id,last_event_id)
   VALUES(p_tenant,p_donation,e.provider_account_id,e.livemode,refund,amount,d.currency,'pending',p_event,p_event) RETURNING * INTO r;
 END IF;
 IF status IN ('pending','requires_action') THEN RETURN 'pending'; END IF;
 delta:=CASE WHEN status='succeeded' THEN amount WHEN prior_state='confirmed' THEN -amount ELSE 0 END;
 IF delta>0 AND delta + GREATEST(COALESCE(d.refund_amount,0),COALESCE((SELECT sum(f.amount) FROM private.gift_refunds f
   WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.state='confirmed' AND NOT f.posted),0))>d.amount THEN RETURN 'needs_review'; END IF;
 IF gift IS NOT NULL AND delta>0 THEN
   -- Validate stored named lines and the corrected balance before changing the refund.
   BEGIN
     PERFORM a.line_id FROM private.refund_allocations(p_tenant,gift,amount,r.named_lines) a;
   EXCEPTION WHEN invalid_parameter_value OR invalid_text_representation OR numeric_value_out_of_range THEN
     RETURN 'needs_review';
   END;
 END IF;
 UPDATE private.gift_refunds f SET state=CASE WHEN status='succeeded' THEN 'confirmed' ELSE 'failed' END,last_event_id=p_event
 WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
 IF delta=0 THEN RETURN 'failed'; END IF;
 IF gift IS NOT NULL THEN
   PERFORM private.book_gift_refund(p_tenant,gift,r,delta<0);
 END IF;
 IF gift IS NOT NULL OR d.intake_format<>'line_based' THEN
   total:=COALESCE(d.refund_amount,0)+delta;
   UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END,
     status=CASE WHEN v.intake_format='line_based' THEN v.status WHEN total=v.amount THEN 'refunded' WHEN v.status='refunded' THEN 'completed' ELSE v.status END
   WHERE v.tenant_id=p_tenant AND v.id=p_donation;
   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
 ELSE
   SELECT COALESCE(sum(f.amount),0) INTO total FROM private.gift_refunds f WHERE f.tenant_id=p_tenant AND f.donation_id=p_donation AND f.state='confirmed';
   IF total=d.amount OR EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.id=stage AND s.tenant_id=p_tenant AND s.status='refunded') THEN
     UPDATE public.staged_gifts s SET status=CASE WHEN total=d.amount THEN 'refunded' ELSE 'needs_review' END,
       review_reason=CASE WHEN total<>d.amount THEN 'Refund failed after confirmation' ELSE s.review_reason END
      WHERE s.tenant_id=p_tenant AND s.id=stage;
   END IF;
   IF total=d.amount OR delta<0 OR COALESCE(d.refund_amount,0)>0 THEN
     UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END
      WHERE v.tenant_id=p_tenant AND v.id=p_donation;
   END IF;
 END IF;
 RETURN CASE WHEN delta<0 THEN 'reinstated' ELSE 'confirmed' END;
END $function$;

CREATE OR REPLACE FUNCTION private.auto_post_refund_or_deferred(p_tenant_id uuid, p_staged_gift_id uuid, p_donation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE
  v_donation RECORD;
BEGIN
  IF EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=p_tenant_id AND c.donation_id=p_donation_id AND c.status='open') THEN
    RETURN pg_catalog.jsonb_build_object('outcome','waiting','waiting_on','dispute_reserved','tenant_id',p_tenant_id,'staged_gift_id',p_staged_gift_id);
  END IF;
  SELECT d.stripe_payment_intent_id, d.provider_account_ref, d.livemode INTO v_donation
    FROM public.donations AS d WHERE d.tenant_id = p_tenant_id AND d.id = p_donation_id;
  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.donation_id = p_donation_id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'refund_reserved',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.donation_id = p_donation_id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'refusal', 'staged_gift_refunded_or_closed',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = p_tenant_id
     WHERE l.tenant_id = p_tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = p_donation_id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'waiting',
      'waiting_on', 'deferred_event',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  END IF;
  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.post_preposted_dispute_loss() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE c public.gift_disputes%ROWTYPE; gift uuid;
BEGIN
 FOR c IN SELECT d.* FROM public.gift_disputes d WHERE d.tenant_id=NEW.tenant_id AND d.donation_id=NEW.donation_id
   AND d.status='lost' AND NOT d.loss_posted ORDER BY d.id FOR UPDATE LOOP
   SELECT g.id INTO STRICT gift FROM public.posted_gifts g WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.id;
   PERFORM private.book_gift_effect(c.tenant_id,gift,c.donation_id,c.dispute_id,c.amount_cents,NULL,'dispute',false);
   UPDATE public.gift_disputes d SET loss_posted=true WHERE d.id=c.id AND d.tenant_id=NEW.tenant_id;
 END LOOP;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.post_preposted_dispute_loss() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE OR REPLACE TRIGGER staged_gifts_finish_disputes AFTER UPDATE OF status ON public.staged_gifts
 FOR EACH ROW WHEN (NEW.intake_format='line_based' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION private.post_preposted_dispute_loss();

DO $claim$
DECLARE
 body text;
 old_guard constant text:=$old$AND f.fact_reason IN ('refund','void')) THEN$old$;
 new_guard constant text:=$new$AND f.fact_reason IN ('refund','dispute','void')) THEN$new$;
BEGIN
 SELECT prosrc INTO STRICT body FROM pg_catalog.pg_proc
  WHERE oid='public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure;
 IF pg_catalog.strpos(body,new_guard)=0 THEN
   IF pg_catalog.array_length(pg_catalog.string_to_array(body,old_guard),1)<>2 THEN
     RAISE EXCEPTION 'Unrecognized receipt successor check';
   END IF;
   EXECUTE pg_catalog.format($ddl$CREATE OR REPLACE FUNCTION public.mail_delivery_claim(
     p_tenant_id uuid,p_id uuid,p_request_digest text,p_consent jsonb DEFAULT NULL,
     p_refusal_message text DEFAULT NULL,p_withhold text DEFAULT NULL,p_take_up boolean DEFAULT false)
     RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS %L$ddl$,
     pg_catalog.replace(body,old_guard,new_guard));
 END IF;
END $claim$;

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

  v_now := pg_catalog.clock_timestamp();

  IF v_event.event_type LIKE 'charge.dispute.%' THEN
    SELECT t.id INTO v_task
      FROM public.mission_control_tasks t
      JOIN public.mission_control_task_links l ON l.tenant_id=t.tenant_id AND l.task_id=t.id AND l.record_type='stripe_connect_event'
      JOIN public.stripe_connect_events prior ON prior.tenant_id=t.tenant_id AND prior.id::text=l.record_id
     WHERE t.tenant_id=p_tenant_id AND t.status IN ('open','in_progress') AND t.issue_type IN ('payment_dispute','payment_event_deferred','payment_refund_review')
       AND prior.event_type LIKE 'charge.dispute.%' AND prior.provider_account_id=v_event.provider_account_id AND prior.livemode=v_event.livemode
       AND prior.raw_payload#>>'{data,object,id}'=v_event.raw_payload#>>'{data,object,id}'
       AND prior.raw_payload#>>'{data,object,payment_intent}' IS NOT DISTINCT FROM v_pi
     ORDER BY t.created_at,t.id LIMIT 1;
  END IF;
  IF v_task IS NULL AND v_intake IS NOT NULL THEN
    SELECT l.task_id
      INTO v_task
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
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
        'Stripe event %s (%s, account %s, livemode %s) names PaymentIntent %s, intake %s. It changed no money row: connected refunds and disputes are applied from WP8c.',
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
    END IF;
  END IF;

  INSERT INTO public.mission_control_task_links (
    tenant_id, task_id, record_type, record_id, relationship, metadata
  )
  VALUES (
    p_tenant_id, v_task, 'stripe_connect_event', p_event_id::TEXT, 'payment_event_deferred',
    pg_catalog.jsonb_build_object(
      'event_type', v_event.event_type,
      'stripe_event_id', v_event.stripe_event_id,
      'payment_object_id', v_pi
    )
  );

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

CREATE OR REPLACE FUNCTION tenant_guard.claim_deferred_dispute(p_tenant_id uuid, p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE e record; winning integer;
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 SELECT s.id,s.processing_status,s.event_type,s.process_attempts,s.processing_outcome,s.next_attempt_at INTO e
 FROM public.stripe_connect_events s WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Dispute event unavailable' USING ERRCODE='42501'; END IF;
 IF e.processing_status<>'deferred' OR e.processing_outcome->>'outcome'='needs_review' OR e.event_type NOT LIKE 'charge.dispute.%' THEN
   RETURN pg_catalog.jsonb_build_object('claimed',false,'terminal',true); END IF;
 IF e.processing_outcome ? 'dispute_attempt' AND e.next_attempt_at>pg_catalog.clock_timestamp() THEN
   RETURN pg_catalog.jsonb_build_object('claimed',false,'terminal',false); END IF;
 winning:=e.process_attempts+1;
 UPDATE public.stripe_connect_events s SET process_attempts=winning,next_attempt_at=pg_catalog.clock_timestamp()+interval '120 seconds',
   processing_outcome=COALESCE(s.processing_outcome,'{}')||pg_catalog.jsonb_build_object('outcome','dispute_claimed','dispute_attempt',winning)
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
 RETURN pg_catalog.jsonb_build_object('claimed',true,'attempt',winning);
END $function$;
CREATE OR REPLACE FUNCTION tenant_guard.reduce_deferred_dispute(p_tenant_id uuid,p_event_id uuid,p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
 e record; obj jsonb; c public.gift_disputes%ROWTYPE; intake record; stage uuid; gift uuid; task uuid;
 provider_id text; provider_status text; next_state text; amount bigint; decision text; prior_state text;
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 SELECT s.id,s.provider_account_id,s.livemode,s.stripe_event_id,s.event_type,s.raw_payload,s.event_created_at,s.processing_status,
   s.process_attempts,s.processing_outcome,s.next_attempt_at INTO e FROM public.stripe_connect_events s
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Dispute unavailable' USING ERRCODE='42501'; END IF;
 IF (p_attempt=e.process_attempts AND (e.processing_outcome->>'dispute_attempt')::integer=p_attempt) IS NOT TRUE THEN
   RAISE EXCEPTION 'Dispute attempt changed' USING ERRCODE='55000';
 END IF;
 IF e.processing_status='processed' THEN RETURN e.processing_outcome; END IF;
 IF (e.processing_status='deferred' AND e.processing_outcome->>'outcome'='dispute_claimed' AND e.next_attempt_at>pg_catalog.clock_timestamp() AND e.event_type LIKE 'charge.dispute.%') IS NOT TRUE THEN
   RAISE EXCEPTION 'Dispute claim expired' USING ERRCODE='55000';
 END IF;
 decision:='applied';
 obj:=e.raw_payload#>'{data,object}'; provider_id:=obj->>'id'; provider_status:=obj->>'status';
 next_state:=CASE WHEN provider_status IN ('warning_needs_response','warning_under_review') THEN 'warning'
   WHEN provider_status IN ('warning_closed','prevented') THEN 'closed'
   WHEN provider_status IN ('needs_response','under_review') THEN 'open' WHEN provider_status IN ('lost','won') THEN provider_status END;
 task:=(e.processing_outcome->>'task_id')::uuid;
 IF (e.raw_payload->>'id'=e.stripe_event_id AND e.raw_payload->>'type'=e.event_type AND e.raw_payload->>'account'=e.provider_account_id
     AND e.raw_payload->'livemode'=pg_catalog.to_jsonb(e.livemode) AND obj->>'object'='dispute' AND provider_id ~ '^(dp|du)_[A-Za-z0-9]+$'
     AND obj->>'payment_intent' ~ '^pi_[A-Za-z0-9]+$' AND pg_catalog.jsonb_typeof(obj->'amount')='number'
     AND obj->>'amount' ~ '^[1-9][0-9]{0,14}$' AND next_state IS NOT NULL
     AND (NOT (obj?'livemode') OR obj->'livemode'=pg_catalog.to_jsonb(e.livemode))) IS NOT TRUE THEN
   decision:='needs_review';
 ELSE
   amount:=(obj->>'amount')::bigint;
   SELECT d.id,d.currency,d.amount,d.legal_entity_id INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant_id
    AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=obj->>'payment_intent';
   IF intake.id IS NULL THEN decision:='waiting_for_evidence';
   ELSIF obj->>'currency' IS DISTINCT FROM intake.currency OR amount>intake.amount THEN decision:='needs_review';
   ELSE
     SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=intake.id;
     PERFORM l.id FROM public.email_send_logs l WHERE l.tenant_id=p_tenant_id AND l.staged_gift_id=stage
       AND l.purpose IN ('receipt','updated_receipt') ORDER BY l.id FOR NO KEY UPDATE;
     PERFORM d.id FROM public.donations d WHERE d.tenant_id=p_tenant_id AND d.id=intake.id
       AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=obj->>'payment_intent' FOR NO KEY UPDATE;
     IF NOT FOUND THEN RAISE EXCEPTION 'Payment anchor changed' USING ERRCODE='40001'; END IF;
     PERFORM s.id FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.id=stage FOR NO KEY UPDATE;
     SELECT g.id INTO gift FROM public.posted_gifts g WHERE g.tenant_id=p_tenant_id AND g.donation_id=intake.id;
     PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(e.provider_account_id||e.livemode::text||provider_id,2681));
     SELECT d.* INTO c FROM public.gift_disputes d WHERE d.tenant_id=p_tenant_id AND d.provider_account_ref=e.provider_account_id
       AND d.livemode=e.livemode AND d.dispute_id=provider_id FOR UPDATE;
     prior_state:=c.status;
     IF c.id IS NOT NULL AND (c.donation_id<>intake.id OR c.amount_cents<>amount OR c.currency<>intake.currency) THEN decision:='needs_review';
     ELSIF c.status='won' OR (c.status='lost' AND next_state<>'won')
       OR (next_state IN ('warning','open','closed') AND e.event_created_at<c.observed_at)
       OR (c.status='open' AND provider_status LIKE 'warning_%')
       OR (c.status='closed' AND next_state='warning') THEN
       NULL;
     ELSIF c.status=next_state THEN
       UPDATE public.gift_disputes d SET observed_at=e.event_created_at,last_event_id=p_event_id
        WHERE d.tenant_id=p_tenant_id AND d.id=c.id AND d.observed_at<e.event_created_at;
     ELSIF next_state IN ('lost','won') AND stage IS NULL THEN decision:='waiting_for_evidence';
     ELSIF next_state IN ('open','lost') AND amount>private.available_dispute_cents(p_tenant_id,intake.id,provider_id,NULL,NULL) THEN
       decision:='needs_review';
     ELSE
       IF c.id IS NULL THEN
         INSERT INTO public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,amount_cents,currency,status,last_event_id,observed_at)
         VALUES(p_tenant_id,intake.id,e.provider_account_id,e.livemode,obj->>'payment_intent',provider_id,amount,intake.currency,next_state,p_event_id,e.event_created_at)
         RETURNING * INTO c;
       ELSE
         UPDATE public.gift_disputes d SET status=next_state,last_event_id=p_event_id,observed_at=greatest(c.observed_at,e.event_created_at)
          WHERE d.tenant_id=p_tenant_id AND d.id=c.id RETURNING * INTO c;
       END IF;
       IF gift IS NOT NULL AND (next_state='lost' OR (next_state='won' AND prior_state='lost' AND c.loss_posted)) THEN
         PERFORM private.book_gift_effect(p_tenant_id,gift,intake.id,provider_id,amount,NULL,'dispute',next_state='won');
         UPDATE public.gift_disputes d SET loss_posted=(next_state='lost') WHERE d.tenant_id=p_tenant_id AND d.id=c.id;
       ELSIF gift IS NULL AND next_state IN ('lost','won') THEN
         INSERT INTO public.staged_gift_holds(tenant_id,staged_gift_id,donation_id,legal_entity_id,reason,details)
         VALUES(p_tenant_id,stage,intake.id,intake.legal_entity_id,'dispute_review',pg_catalog.jsonb_build_object('case_id',c.id))
         ON CONFLICT(tenant_id,staged_gift_id,reason) WHERE resolved_at IS NULL DO NOTHING;
         UPDATE public.staged_gifts s SET status='needs_review',review_reason='held' WHERE s.tenant_id=p_tenant_id AND s.id=stage AND s.status NOT IN ('posted','refunded','voided','failed');
       END IF;
     END IF;
   END IF;
 END IF;
 UPDATE public.stripe_connect_events s SET processing_status=CASE WHEN decision='applied' THEN 'processed' ELSE 'deferred' END,
   processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('outcome',decision),
   next_attempt_at=pg_catalog.clock_timestamp()+interval '30 minutes',updated_at=pg_catalog.clock_timestamp()
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
 IF decision='applied' THEN
   UPDATE public.mission_control_tasks t SET issue_type='payment_dispute' WHERE t.tenant_id=p_tenant_id AND t.id=task
     AND t.issue_type='payment_event_deferred' AND NOT EXISTS(
       SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
       WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.event_type NOT LIKE 'charge.dispute.%');
   -- Release the posting barrier on a shared task only when its other evidence
   -- has settled. Open disputes still reserve their own amount on the intake.
   UPDATE public.mission_control_tasks t SET issue_type='payment_refund_review'
    WHERE t.tenant_id=p_tenant_id AND t.id=task AND t.issue_type='payment_event_deferred'
      AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
        WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.processing_status='deferred')
      AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f
        WHERE f.tenant_id=p_tenant_id AND f.donation_id=intake.id AND (f.state='pending' OR (f.state='failed' AND gift IS NULL)));
   UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
     'Payment dispute %s. Disputed amount %s minor units (%s). Reserved %s minor units.',
     c.status,pg_catalog.to_char(c.amount_cents,'FM999,999,999,999,990'),pg_catalog.upper(c.currency),
     pg_catalog.to_char(c.reserved_cents,'FM999,999,999,999,990'))
    WHERE t.tenant_id=p_tenant_id AND t.id=task AND t.issue_type='payment_dispute' AND c.id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id WHERE l.tenant_id=p_tenant_id AND l.task_id=task
        AND l.record_type='stripe_connect_event' AND s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);
   IF stage IS NOT NULL AND gift IS NULL AND next_state='closed' AND prior_state='open' AND c.status='closed' THEN
     PERFORM tenant_guard.auto_post_staged_gift(p_tenant_id,stage);
   END IF;
 END IF;
 RETURN pg_catalog.jsonb_build_object('outcome',decision);
END $$;
REVOKE ALL ON FUNCTION tenant_guard.claim_deferred_dispute(uuid,uuid),tenant_guard.reduce_deferred_dispute(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_deferred_dispute(uuid,uuid),tenant_guard.reduce_deferred_dispute(uuid,uuid,integer) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
CREATE OR REPLACE FUNCTION public.claim_deferred_dispute(p_event_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE tenant uuid;
BEGIN
 SELECT e.tenant_id INTO tenant FROM public.stripe_connect_events e WHERE e.id=p_event_id;
 IF tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor'); END IF;
 RETURN tenant_guard.claim_deferred_dispute(tenant,p_event_id);
END $function$;
REVOKE ALL ON FUNCTION public.claim_deferred_dispute(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_deferred_dispute(uuid) TO service_role;
CREATE OR REPLACE FUNCTION public.reduce_deferred_dispute(p_event_id uuid, p_attempt integer)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
DECLARE tenant uuid;
BEGIN
 SELECT e.tenant_id INTO tenant FROM public.stripe_connect_events e WHERE e.id=p_event_id;
 IF tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor'); END IF;
 RETURN tenant_guard.reduce_deferred_dispute(tenant,p_event_id,p_attempt);
END $function$;
REVOKE ALL ON FUNCTION public.reduce_deferred_dispute(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reduce_deferred_dispute(uuid,integer) TO service_role;

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
  (SELECT 'dispute_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
    WHERE pg_catalog.has_function_privilege('service_role','public.claim_deferred_dispute(uuid)','EXECUTE')
      AND e.processing_status='deferred' AND e.event_type LIKE 'charge.dispute.%'
      AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
      AND (NOT coalesce(e.processing_outcome ? 'dispute_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
    ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT 'refund_event'::text,e.id,e.tenant_id,e.event_type FROM public.stripe_connect_events e
   WHERE e.processing_status='deferred' AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
    AND pg_catalog.has_function_privilege('service_role','public.claim_deferred_refund(uuid)','EXECUTE')
    AND e.processing_outcome->>'outcome' IS DISTINCT FROM 'needs_review'
    AND (NOT COALESCE(e.processing_outcome ? 'refund_attempt',false) OR e.next_attempt_at<=pg_catalog.clock_timestamp())
   ORDER BY e.next_attempt_at NULLS FIRST,e.received_at,e.id LIMIT p_limit)
  UNION ALL
  (SELECT 'operation'::TEXT, o.id, o.tenant_id, o.request_kind
     FROM public.donation_saga_outbox AS o
    WHERE o.kind = 'provider_request'
      AND ((o.status = 'queued' AND o.next_attempt_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (o.status = 'retry_wait' AND o.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (o.status = 'sending' AND o.lease_expires_at < pg_catalog.clock_timestamp()))
      AND (
        o.attempt_count >= o.max_attempts
        OR (o.first_sent_at IS NOT NULL
            AND o.send_deadline <= pg_catalog.clock_timestamp() + INTERVAL '900 seconds')
        OR ((o.request_kind <> 'create_payment'
             OR EXISTS (
               SELECT 1
                 FROM public.tenants AS t
                WHERE t.id = o.tenant_id
                  AND t.status = 'active'
             ))
            AND EXISTS (
              SELECT 1
                FROM public.donations AS d
                JOIN public.payment_account_bindings AS b
                  ON b.tenant_id = d.tenant_id
                 AND b.id = d.payment_account_binding_id
               WHERE d.tenant_id = o.tenant_id
                 AND d.id = o.donation_id
                 AND b.status = 'active'
            ))
      )
    ORDER BY o.next_attempt_at, o.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'unpaid'::TEXT, d.id, d.tenant_id, NULL::TEXT
     FROM public.donations AS d
    WHERE d.intake_format = 'line_based'
      AND d.status IN ('pending', 'failed')
      AND d.created_at <= pg_catalog.clock_timestamp() - INTERVAL '7 days'
    ORDER BY d.created_at, d.id
    LIMIT p_limit)
  UNION ALL
  (SELECT CASE WHEN e.event_type LIKE 'v2.core.account%' THEN 'account_event' ELSE 'payment_event' END,
          e.id,
          e.tenant_id,
          CASE WHEN e.event_type LIKE 'v2.core.account%'
               THEN e.event_type || '|' || e.provider_account_id
               ELSE e.event_type END
     FROM public.stripe_connect_events AS e
    WHERE e.tenant_id IS NOT NULL
      AND ((e.processing_status = 'received' AND e.received_at <= pg_catalog.clock_timestamp() - INTERVAL '2 minutes')
           OR (e.processing_status = 'failed' AND e.next_attempt_at <= pg_catalog.clock_timestamp())
           OR (e.processing_status = 'processing' AND e.lease_expires_at < pg_catalog.clock_timestamp()))
    ORDER BY e.received_at, e.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'auto_post'::TEXT, g.id, g.tenant_id, NULL::TEXT
     FROM public.staged_gifts AS g
     JOIN public.contribution_approval_policies AS cp
       ON cp.tenant_id = g.tenant_id
      AND cp.auto_posting_enabled
     JOIN public.donations AS d
       ON d.tenant_id = g.tenant_id
      AND d.id = g.donation_id
    WHERE NOT EXISTS(SELECT 1 FROM public.gift_disputes c WHERE c.tenant_id=g.tenant_id AND c.donation_id=g.donation_id AND c.status='open')
      AND g.intake_format = 'line_based'
      AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed')
      AND g.donor_id IS NOT NULL
      AND d.status = 'completed'
      AND COALESCE(d.refund_amount, 0) = 0
      AND EXISTS (
        SELECT 1
          FROM public.tenants AS t
         WHERE t.id = g.tenant_id
           AND t.status = 'active'
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gifts AS p
         WHERE p.tenant_id = g.tenant_id
           AND (p.staged_gift_id = g.id OR p.donation_id = g.donation_id)
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = g.tenant_id
           AND h.staged_gift_id = g.id
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.contribution_refund_attempts AS r
         WHERE r.tenant_id = g.tenant_id
           AND r.donation_id = g.donation_id
           AND (
             r.state = 'claimed'
             OR (
               r.state = 'finalized'
               AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled')
             )
           )
      )
      AND NOT (
        d.stripe_payment_intent_id IS NOT NULL
        AND EXISTS (
          SELECT 1
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = g.tenant_id
             AND e.processing_status NOT IN ('processed', 'ignored')
             AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode
             AND (
               e.event_type LIKE 'charge.refund%'
               OR e.event_type LIKE 'refund.%'
               OR e.event_type LIKE 'charge.dispute.%'
             )
             AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = d.stripe_payment_intent_id
        )
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.mission_control_task_links AS l
          JOIN public.mission_control_tasks AS mt
            ON mt.id = l.task_id
           AND mt.tenant_id = l.tenant_id
         WHERE l.tenant_id = g.tenant_id
           AND l.record_type = 'donation'
           AND l.record_id = g.donation_id::TEXT
           AND mt.issue_type = 'payment_event_deferred'
           AND mt.status NOT IN ('resolved', 'closed', 'completed')
      )
      AND g.amount = (
        SELECT pg_catalog.sum(a.amount)
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = g.tenant_id
           AND a.staged_gift_id = g.id
      )
    ORDER BY g.created_at, g.id
    LIMIT p_limit)
  UNION ALL
  (SELECT 'account'::TEXT, a.id, a.tenant_id, a.provider_account_id
     FROM public.payment_provider_accounts AS a
     JOIN public.payment_account_bindings AS b
       ON b.tenant_id = a.tenant_id
      AND b.legal_entity_id = a.legal_entity_id
      AND b.provider_account_ref = a.provider_account_id
      AND b.livemode = a.livemode
    WHERE a.livemode = false
      AND b.status IN ('pending', 'active', 'restricted')
    ORDER BY a.reconciled_at NULLS FIRST, a.id
    LIMIT p_limit);
$function$;

-- The donor-only overload includes the returned balance without the case or its provider identity.
CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_tenant(p_tenant_id uuid,p_donor_id uuid,p_donor_reversals boolean)
RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,donation_id uuid,fund_id uuid,missionary_id uuid,legal_entity_id uuid,
 donor_id uuid,is_anonymous boolean,gift_date date,currency text,effective_amount_cents bigint,fee_cover_amount_cents bigint,
 recorded_outside_asym boolean,posted_at timestamptz,reversed_amount_cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT l.*,coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
   WHERE c.tenant_id=l.tenant_id AND c.donation_id=l.donation_id AND c.loss_posted AND c.status='lost'),0)::bigint
 FROM public.posted_gift_effective_lines_for_tenant(p_tenant_id,p_donor_id,NULL::uuid,NULL::uuid,NULL::date,NULL::date) l
 WHERE p_donor_reversals AND p_donor_id IS NOT NULL AND l.donor_id=p_donor_id
 ORDER BY l.gift_date DESC,l.posted_gift_id,l.fund_id NULLS LAST,l.missionary_id NULLS LAST
$$;
REVOKE ALL ON FUNCTION public.posted_gift_effective_lines_for_tenant(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.posted_gift_effective_lines_for_tenant(uuid,uuid,boolean) TO service_role;

INSERT INTO public.field_policies(record_type,field_key,surface,visible,editable,exportable,sensitivity_category)
SELECT 'gift_disputes',key,surface,show AND surface='mission_control',false,false,category::public.field_sensitivity_category
FROM (VALUES
 ('id','internal',true),
 ('tenant_id','internal',true),
 ('donation_id','internal',true),
 ('provider_account_ref','financial',false),
 ('livemode','internal',false),
 ('payment_intent_id','financial',false),
 ('dispute_id','financial',false),
 ('amount_cents','financial',true),
 ('currency','financial',true),
 ('status','care',true),
 ('reserved_cents','financial',true),
 ('loss_posted','financial',false),
 ('reinstates_void_id','internal',false),
 ('reinstatement_fact_id','internal',false),
 ('last_event_id','internal',false),
 ('observed_at','security',true)) fields(key,category,show) CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']::text[]) surface
ON CONFLICT DO NOTHING;
NOTIFY pgrst,'reload schema';
COMMIT;
