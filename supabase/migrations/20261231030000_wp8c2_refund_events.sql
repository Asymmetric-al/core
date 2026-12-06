-- Apply signed connected-account refunds from the existing money schedule.
-- The observations CHECK takes ACCESS EXCLUSIVE on payment_observations, then
-- SHARE UPDATE EXCLUSIVE for validation. CREATE INDEX IF NOT EXISTS takes SHARE on
-- stripe_connect_events. New private tables and indexes take ACCESS EXCLUSIVE on
-- their own objects. Foreign keys take SHARE ROW EXCLUSIVE on tenants, donations,
-- stripe_connect_events, email_send_logs and gift_receipt_facts. Adding the trigger
-- takes SHARE ROW EXCLUSIVE on staged_gifts; new policies lock email_send_logs.
-- Legacy import reads donations, contribution_refund_attempts and stripe_raw_events and writes its
-- private markers. Runtime locks the event, delivery rows, intake, stage, refund
-- identity and gift advisory key (2681). No provider call runs under these locks.
-- Recovery probe: SELECT to_regprocedure('public.reduce_deferred_refund(uuid,integer)');
-- Down: run rollback_20261231030000_wp8c2_refund_events.sql to pause refund claims.
-- Keep receipt supersession, review holds, the ledger and deduplication evidence.
-- Reapply this migration to resume the worker.
BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE IF NOT EXISTS private.gift_refunds (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT, donation_id uuid NOT NULL, account text NOT NULL, livemode boolean NOT NULL,
 refund_id text NOT NULL CHECK (refund_id ~ '^re_[A-Za-z0-9]+$'),
 amount bigint CHECK (amount>0), currency text NOT NULL,
 state text NOT NULL CHECK (state IN ('pending','confirmed','failed')),
 posted boolean NOT NULL DEFAULT false, named_lines jsonb,
 first_event_id uuid, last_event_id uuid,
 PRIMARY KEY(account,livemode,refund_id),
 FOREIGN KEY(tenant_id,donation_id) REFERENCES public.donations(tenant_id,id),
 FOREIGN KEY(tenant_id,last_event_id,account,livemode) REFERENCES public.stripe_connect_events(tenant_id,id,provider_account_id,livemode),
 FOREIGN KEY(tenant_id,first_event_id,account,livemode) REFERENCES public.stripe_connect_events(tenant_id,id,provider_account_id,livemode)
);
ALTER TABLE private.gift_refunds
 ADD COLUMN IF NOT EXISTS reinstates_void_id uuid REFERENCES public.gift_receipt_facts(id),
 ADD COLUMN IF NOT EXISTS reinstatement_fact_id uuid REFERENCES public.gift_receipt_facts(id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX IF NOT EXISTS gift_refunds_donation ON private.gift_refunds(tenant_id,donation_id);
ALTER TABLE private.gift_refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gift_refunds FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_isolation ON private.gift_refunds;
CREATE POLICY tenant_guard_isolation ON private.gift_refunds FOR ALL TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id()))
 WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.gift_refunds FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON private.gift_refunds TO tenant_guard;

CREATE TABLE IF NOT EXISTS private.refund_receipt_corrections (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT, delivery_id uuid NOT NULL REFERENCES public.email_send_logs(id),
 facts_id uuid NOT NULL REFERENCES public.gift_receipt_facts(id),
 PRIMARY KEY(tenant_id,delivery_id,facts_id)
);
ALTER TABLE private.refund_receipt_corrections ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.refund_receipt_corrections FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_isolation ON private.refund_receipt_corrections;
CREATE POLICY tenant_guard_isolation ON private.refund_receipt_corrections FOR ALL TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id()))
 WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.refund_receipt_corrections FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON private.refund_receipt_corrections TO tenant_guard;

-- Standalone legacy credentials never implied a connected account or a mode.
-- Preserve their confirmed effects and unresolved references under the old
-- tenant, intake and payment identity without inventing a Connect binding.
CREATE TABLE IF NOT EXISTS private.legacy_refund_effects (
 tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
 donation_id uuid NOT NULL, payment_intent text NOT NULL, refund_id text NOT NULL,
 amount bigint CHECK (amount>0), currency text NOT NULL, account text, livemode boolean,
 CHECK ((account IS NULL)=(livemode IS NULL)),
 PRIMARY KEY(tenant_id,donation_id,refund_id),
 FOREIGN KEY(tenant_id,donation_id) REFERENCES public.donations(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS legacy_refund_effects_lookup ON private.legacy_refund_effects(tenant_id,payment_intent,refund_id);
ALTER TABLE private.legacy_refund_effects ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.legacy_refund_effects FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_guard_isolation ON private.legacy_refund_effects;
CREATE POLICY tenant_guard_isolation ON private.legacy_refund_effects FOR SELECT TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id()));
REVOKE ALL ON private.legacy_refund_effects FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.legacy_refund_effects TO tenant_guard;
CREATE OR REPLACE FUNCTION private.import_legacy_refund_effects() RETURNS void
LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 INSERT INTO private.legacy_refund_effects(tenant_id,donation_id,payment_intent,refund_id,amount,currency,account,livemode)
 SELECT d.tenant_id,d.id,d.stripe_payment_intent_id,refs.id,
   CASE WHEN a.provider_outcome->>'status'='succeeded' AND d.refund_amount>=a.requested_amount THEN a.requested_amount END,d.currency,anchor.account,anchor.livemode
 FROM public.donations d CROSS JOIN LATERAL (
   SELECT unnest(d.stripe_refund_ids) AS id UNION
   SELECT v.provider_reference_id FROM public.contribution_refund_attempts v
    WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id AND v.state='finalized' AND v.provider_outcome->>'status'='succeeded'
 ) refs LEFT JOIN public.contribution_refund_attempts a ON a.tenant_id=d.tenant_id AND a.donation_id=d.id AND a.provider_reference_id=refs.id
 LEFT JOIN LATERAL (
   SELECT CASE WHEN count(*)=1 THEN min(match.account) END AS account,
          CASE WHEN count(*)=1 THEN bool_and(match.livemode) END AS livemode
   FROM (SELECT DISTINCT h.stripe_account AS account,h.livemode FROM public.stripe_raw_events h
     WHERE h.tenant_id=d.tenant_id AND h.donation_id=d.id AND h.payment_intent_id=d.stripe_payment_intent_id
      AND h.processing_status='processed' AND h.signature_header_present AND h.stripe_account IS NOT NULL
      AND h.raw_payload->>'account'=h.stripe_account AND h.raw_payload->'livemode'=pg_catalog.to_jsonb(h.livemode)
      AND h.raw_payload->>'type'=h.event_type AND h.raw_payload#>>'{data,object,payment_intent}'=h.payment_intent_id
      AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_array_elements(CASE WHEN h.event_type='charge.refunded'
        AND pg_catalog.jsonb_typeof(h.raw_payload#>'{data,object,refunds,data}')='array' THEN h.raw_payload#>'{data,object,refunds,data}'
        ELSE pg_catalog.jsonb_build_array(h.raw_payload#>'{data,object}') END) item
        WHERE item->>'object'='refund' AND item->>'id'=refs.id AND item->>'status'='succeeded'
          AND item->>'currency'=d.currency AND item->'amount'=pg_catalog.to_jsonb(a.requested_amount))
     LIMIT 2) match
 ) anchor ON true
 WHERE d.intake_format='legacy_header' AND d.tenant_id IS NOT NULL AND d.stripe_payment_intent_id IS NOT NULL AND refs.id ~ '^re_[A-Za-z0-9]+$'
 ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION private.import_legacy_refund_effects() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
DO $import$
BEGIN
 IF pg_catalog.to_regprocedure('tenant_guard.claim_deferred_refund(uuid,uuid)') IS NULL THEN
   PERFORM private.import_legacy_refund_effects();
 END IF;
END $import$;

ALTER TABLE public.payment_observations DROP CONSTRAINT payment_observations_effect_kind_check,
 ADD CONSTRAINT payment_observations_effect_kind_check CHECK(effect_kind IN
 ('processing','succeeded','payment_failed','canceled','refund_confirmed','refund_failed')) NOT VALID;
ALTER TABLE public.payment_observations VALIDATE CONSTRAINT payment_observations_effect_kind_check;
CREATE INDEX IF NOT EXISTS stripe_connect_events_deferred_refund_due ON public.stripe_connect_events(next_attempt_at,received_at,id)
 WHERE processing_status='deferred' AND (event_type LIKE 'refund.%' OR event_type LIKE 'charge.refund%');
GRANT UPDATE(refund_amount,refunded_at) ON public.donations TO tenant_guard;
GRANT SELECT(requested_amount,provider_reference_id) ON public.contribution_refund_attempts TO tenant_guard;
GRANT UPDATE(issue_type,description) ON public.mission_control_tasks TO tenant_guard;
GRANT SELECT(id,tenant_id,purpose,staged_gift_id,status), UPDATE(status,error_code) ON public.email_send_logs TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.mail_error_needs_scrub(text) TO tenant_guard;
DROP POLICY IF EXISTS refund_delivery_evidence_read ON public.email_send_logs;
CREATE POLICY refund_delivery_evidence_read ON public.email_send_logs FOR SELECT TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id()) AND purpose IN ('receipt','updated_receipt'));
DROP POLICY IF EXISTS refund_delivery_evidence_lock ON public.email_send_logs;
CREATE POLICY refund_delivery_evidence_lock ON public.email_send_logs FOR UPDATE TO tenant_guard
 USING(tenant_id=(SELECT tenant_guard.current_tenant_id()) AND purpose IN ('receipt','updated_receipt'))
 WITH CHECK(tenant_id=(SELECT tenant_guard.current_tenant_id()) AND purpose IN ('receipt','updated_receipt'));

-- Only effective balances of the entered tenant are visible to the reducer.
CREATE OR REPLACE FUNCTION private.refundable_gift_lines(p_gift uuid)
RETURNS TABLE(tenant_id uuid,posted_gift_id uuid,posted_gift_line_id uuid,line_number integer,cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 WITH balances AS (
   SELECT l.tenant_id,l.id,l.posted_gift_id,l.line_number,l.is_fee_cover,
     GREATEST(0,l.amount+COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
       WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0)) AS balance
   FROM public.posted_gift_lines l WHERE l.tenant_id=(SELECT tenant_guard.current_tenant_id()) AND l.posted_gift_id=p_gift
 ), designated AS (
   SELECT b.*,sum(balance) OVER() AS original,
     COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
       WHERE e.tenant_id=b.tenant_id AND e.posted_gift_id=p_gift AND e.posted_gift_line_id IS NULL),0) AS change
   FROM balances b WHERE NOT b.is_fee_cover
 ), shares AS (
   SELECT d.*,GREATEST(0,original+change) AS target,
     COALESCE(floor(GREATEST(0,original+change)*balance/NULLIF(original,0)),0) AS base,
     mod(GREATEST(0,original+change)*balance,NULLIF(original,0)) AS remainder
   FROM designated d
 )
 SELECT s.tenant_id,s.posted_gift_id,s.id,s.line_number,
   CASE WHEN original=0 THEN 0 ELSE base+(row_number() OVER(ORDER BY remainder DESC,balance DESC,s.line_number)
      <=target-sum(base) OVER())::int END::bigint FROM shares s
 UNION ALL SELECT b.tenant_id,b.posted_gift_id,b.id,b.line_number,b.balance::bigint FROM balances b WHERE b.is_fee_cover
$$;
REVOKE ALL ON FUNCTION private.refundable_gift_lines(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.refundable_gift_lines(uuid) TO tenant_guard;
CREATE OR REPLACE FUNCTION private.refund_fee_balance(p_tenant uuid,p_gift uuid)
RETURNS bigint LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
 SELECT COALESCE(sum(l.amount+COALESCE((SELECT sum(e.amount_delta_cents) FROM public.posted_gift_entries e
   WHERE e.tenant_id=l.tenant_id AND e.posted_gift_line_id=l.id),0)),0)::bigint
 FROM public.posted_gift_lines l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.is_fee_cover
$$;
REVOKE ALL ON FUNCTION private.refund_fee_balance(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role,tenant_guard;

-- Named allocations come from Core's stored request, never provider metadata.
CREATE OR REPLACE FUNCTION private.refund_allocations(p_tenant uuid,p_gift uuid,p_amount bigint,p_named jsonb)
RETURNS TABLE(line_id uuid,cents bigint) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE available bigint;
BEGIN
 IF p_named IS NOT NULL THEN
   IF pg_catalog.jsonb_typeof(p_named)<>'object' OR p_amount IS DISTINCT FROM
     (SELECT sum(n.value::bigint) FROM pg_catalog.jsonb_each_text(p_named) n)
     OR EXISTS(SELECT 1 FROM pg_catalog.jsonb_each_text(p_named) n LEFT JOIN private.refundable_gift_lines(p_gift) l
       ON l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.posted_gift_line_id=n.key::uuid
       WHERE l.cents IS NULL OR n.value::bigint NOT BETWEEN 1 AND l.cents) THEN
     RAISE EXCEPTION 'Invalid named refund allocation' USING ERRCODE='22023';
   END IF;
   RETURN QUERY SELECT n.key::uuid,n.value::bigint FROM pg_catalog.jsonb_each_text(p_named) n;
   RETURN;
 END IF;
 SELECT sum(l.cents) INTO available FROM private.refundable_gift_lines(p_gift) l
   WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift;
 IF p_amount NOT BETWEEN 1 AND COALESCE(available,0) THEN
   RAISE EXCEPTION 'Refund exceeds current gift balance' USING ERRCODE='22023';
 END IF;
 RETURN QUERY WITH shares AS (
   SELECT l.posted_gift_line_id,l.line_number,l.cents AS balance,
     floor(l.cents::numeric*p_amount/available)::bigint AS base,mod(l.cents::numeric*p_amount,available) AS remainder
   FROM private.refundable_gift_lines(p_gift) l WHERE l.tenant_id=p_tenant AND l.posted_gift_id=p_gift AND l.cents>0
 ), ranked AS (
   SELECT s.*,row_number() OVER(ORDER BY remainder DESC,balance DESC,line_number) AS rank,
     p_amount-sum(base) OVER() AS extras FROM shares s
 )
 SELECT r.posted_gift_line_id,r.base+(r.rank<=r.extras)::int FROM ranked r WHERE r.base>0 OR r.rank<=r.extras;
END $$;
REVOKE ALL ON FUNCTION private.refund_allocations(uuid,uuid,bigint,jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.refund_allocations(uuid,uuid,bigint,jsonb) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.book_gift_refund(p_tenant uuid,p_gift uuid,p_refund private.gift_refunds,p_failed boolean)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE
 g public.posted_gifts%ROWTYPE; prior public.gift_receipt_facts%ROWTYPE; next_lines jsonb; next_sum bigint;
 next_fact uuid:=pg_catalog.gen_random_uuid(); kind text; source_prefix text; changes jsonb;
BEGIN
 SELECT pg.* INTO STRICT g FROM public.posted_gifts pg WHERE pg.id=p_gift AND pg.tenant_id=p_tenant AND pg.donation_id=p_refund.donation_id;
 PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(g.id::text,2681));
 SELECT f.* INTO prior FROM public.gift_receipt_facts f WHERE f.tenant_id=p_tenant AND f.posted_gift_id=p_gift ORDER BY f.facts_version DESC LIMIT 1;
 kind:=CASE WHEN p_failed THEN 'refund_reinstatement' ELSE 'refund_reversal' END;
 source_prefix:=p_refund.refund_id||'/';
 IF p_failed THEN
   SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id,-e.amount_delta_cents) INTO changes
   FROM public.posted_gift_entries e WHERE e.tenant_id=p_tenant AND e.posted_gift_id=p_gift
     AND e.entry_kind='refund_reversal' AND e.source_key=source_prefix||e.posted_gift_line_id::text;
 ELSE
   SELECT pg_catalog.jsonb_object_agg(a.line_id,-a.cents) INTO changes
   FROM private.refund_allocations(p_tenant,p_gift,p_refund.amount,p_refund.named_lines) a;
 END IF;
 IF changes IS NULL THEN RAISE EXCEPTION 'Missing refund allocations' USING ERRCODE='55000'; END IF;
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
 IF next_sum IS DISTINCT FROM prior.total_amount_cents+(CASE WHEN p_failed THEN p_refund.amount ELSE -p_refund.amount END) THEN
   RAISE EXCEPTION 'Unbalanced refund receipt' USING ERRCODE='23514';
 END IF;
 IF p_failed AND prior.fact_reason='void' THEN
   UPDATE private.gift_refunds f SET reinstates_void_id=prior.id,reinstatement_fact_id=next_fact
    WHERE f.tenant_id=p_tenant AND f.account=p_refund.account AND f.livemode=p_refund.livemode AND f.refund_id=p_refund.refund_id;
 END IF;
 INSERT INTO public.gift_receipt_facts(id,tenant_id,posted_gift_id,legal_entity_id,donor_id,receipt_number,facts_version,
  fact_reason,donor_legal_name,donor_address,issuer_legal_name,issuer_country_code,issuer_tax_id,currency,gift_date,
  total_amount_cents,tax_deductible_amount_cents,lines_snapshot)
 VALUES(next_fact,p_tenant,p_gift,g.legal_entity_id,prior.donor_id,prior.receipt_number,prior.facts_version+1,
  CASE WHEN next_sum=0 THEN 'void' ELSE 'refund' END,prior.donor_legal_name,prior.donor_address,prior.issuer_legal_name,
  prior.issuer_country_code,prior.issuer_tax_id,prior.currency,prior.gift_date,next_sum,
  GREATEST(0,next_sum-(SELECT initial.total_amount_cents-initial.tax_deductible_amount_cents FROM public.gift_receipt_facts initial
    WHERE initial.tenant_id=p_tenant AND initial.posted_gift_id=p_gift AND initial.facts_version=1)),next_lines)
 RETURNING id INTO next_fact;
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
END $$;
REVOKE ALL ON FUNCTION private.book_gift_refund(uuid,uuid,private.gift_refunds,boolean) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.book_gift_refund(uuid,uuid,private.gift_refunds,boolean) TO tenant_guard;
CREATE OR REPLACE FUNCTION private.finish_preposted_refunds() RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE r private.gift_refunds%ROWTYPE; gift uuid; total bigint:=0;
BEGIN
 SELECT g.id INTO STRICT gift FROM public.posted_gifts g WHERE g.tenant_id=NEW.tenant_id AND g.staged_gift_id=NEW.id;
 FOR r IN SELECT f.* FROM private.gift_refunds f WHERE f.tenant_id=NEW.tenant_id AND f.donation_id=NEW.donation_id
    AND f.state='confirmed' AND NOT f.posted ORDER BY f.first_event_id,f.refund_id FOR UPDATE LOOP
   PERFORM private.book_gift_refund(NEW.tenant_id,gift,r,false);
   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=NEW.tenant_id AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=r.refund_id;
   total:=total+r.amount;
 END LOOP;
 IF total>0 THEN UPDATE public.donations d SET refund_amount=total,refunded_at=now()
   WHERE d.tenant_id=NEW.tenant_id AND d.id=NEW.donation_id; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.finish_preposted_refunds() FROM PUBLIC,anon,authenticated,service_role,tenant_guard;
CREATE OR REPLACE TRIGGER staged_gifts_finish_preposted_refunds AFTER UPDATE OF status ON public.staged_gifts
 FOR EACH ROW WHEN (NEW.intake_format='line_based' AND NEW.status='posted' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION private.finish_preposted_refunds();

CREATE OR REPLACE FUNCTION private.apply_signed_refund(p_tenant uuid,p_event uuid,p_object jsonb,p_donation uuid,p_pi text)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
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
END $$;
REVOKE ALL ON FUNCTION private.apply_signed_refund(uuid,uuid,jsonb,uuid,text) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION private.apply_signed_refund(uuid,uuid,jsonb,uuid,text) TO tenant_guard;

CREATE OR REPLACE FUNCTION public.posted_gift_effective_lines_for_tenant(p_tenant_id uuid, p_donor_id uuid DEFAULT NULL::uuid, p_fund_id uuid DEFAULT NULL::uuid, p_missionary_id uuid DEFAULT NULL::uuid, p_date_from date DEFAULT NULL::date, p_date_to date DEFAULT NULL::date)
 RETURNS TABLE(tenant_id uuid, posted_gift_id uuid, donation_id uuid, fund_id uuid, missionary_id uuid, legal_entity_id uuid, donor_id uuid, is_anonymous boolean, gift_date date, currency text, effective_amount_cents bigint, fee_cover_amount_cents bigint, recorded_outside_asym boolean, posted_at timestamp with time zone)
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT v.tenant_id,
         v.posted_gift_id,
         g.donation_id,
         v.fund_id,
         v.missionary_id,
         v.legal_entity_id,
         CASE WHEN p_missionary_id IS NULL OR NOT v.is_anonymous THEN v.donor_id END,
         v.is_anonymous,
         v.gift_date,
         v.currency,
         v.effective_amount_cents,
         CASE WHEN v.is_void THEN 0 ELSE private.refund_fee_balance(g.tenant_id,g.id) END,
         v.recorded_outside_asym,
         g.posted_at
    FROM private.posted_gift_current_lines AS v
    JOIN public.posted_gifts AS g
      ON g.tenant_id = v.tenant_id
     AND g.id = v.posted_gift_id
   WHERE v.tenant_id = p_tenant_id
     AND (p_donor_id IS NULL OR (v.donor_id = p_donor_id AND (p_missionary_id IS NULL OR NOT v.is_anonymous)))
     AND (p_fund_id IS NULL OR v.fund_id = p_fund_id)
     AND (p_missionary_id IS NULL OR v.missionary_id = p_missionary_id)
     AND (p_date_from IS NULL OR v.gift_date >= p_date_from)
     AND (p_date_to IS NULL OR v.gift_date <= p_date_to)
   ORDER BY v.gift_date DESC, v.posted_gift_id, v.fund_id NULLS LAST, v.missionary_id NULLS LAST;
$function$;

CREATE OR REPLACE FUNCTION public.donor_portal_login_lifetime(p_tenant_id uuid, p_donor_id uuid, p_login_id uuid)
 RETURNS TABLE(given_cents bigint, gift_count bigint)
 LANGUAGE sql
 STABLE PARALLEL UNSAFE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH legacy_settled AS (
    SELECT COALESCE(pg_catalog.sum(GREATEST(0,d.amount-COALESCE(d.refund_amount,0))), 0)::BIGINT AS given_cents,
           pg_catalog.count(*) FILTER(WHERE d.amount>COALESCE(d.refund_amount,0))::BIGINT AS gift_count
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.donor_id = p_donor_id
       AND d.intake_format <> 'line_based'
       AND pg_catalog.lower(d.status) IN ('completed', 'succeeded', 'success')
  ),
  posted_per_gift AS (
    SELECT v.posted_gift_id,
           CASE WHEN bool_or(v.is_void) THEN 0 ELSE
             COALESCE(sum(v.effective_amount_cents),0)::bigint + private.refund_fee_balance(g.tenant_id,g.id)
           END AS gift_cents
      FROM private.posted_gift_current_lines AS v
      JOIN public.posted_gifts AS g
        ON g.tenant_id = v.tenant_id
       AND g.id = v.posted_gift_id
     WHERE v.tenant_id = p_tenant_id
       AND v.donor_id = p_donor_id
     GROUP BY v.posted_gift_id, g.id
  ),
  posted_settled AS (
    SELECT COALESCE(pg_catalog.sum(p.gift_cents), 0)::BIGINT AS given_cents,
           pg_catalog.count(*) FILTER (WHERE p.gift_cents > 0)::BIGINT AS gift_count
      FROM posted_per_gift AS p
  )
  SELECT (l.given_cents + p.given_cents)::BIGINT AS given_cents,
         (l.gift_count + p.gift_count)::BIGINT AS gift_count
    FROM legacy_settled AS l
   CROSS JOIN posted_settled AS p;
$function$;

CREATE OR REPLACE FUNCTION public.money_due_work(p_limit integer)
 RETURNS TABLE(kind text, id uuid, tenant_id uuid, detail text)
 LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
 SET search_path TO ''
AS $function$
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
    WHERE g.intake_format = 'line_based'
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

CREATE OR REPLACE FUNCTION private.serialize_receipt_fact_version()
 RETURNS trigger
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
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
  IF (prior.fact_reason='void' AND NOT (NEW.fact_reason='refund' AND EXISTS (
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

-- Add the successor check at the claim decision on either side of the receipt
-- rollout. Keep that deployment's consent, recipient, digest and take-up checks.
DO $upgrade$
DECLARE
 body text; anchor constant text:='  IF v_withhold IS NOT NULL THEN';
 guard constant text:=$check$  IF v_row.purpose='receipt' AND v_donation IS NOT NULL
     AND (v_withhold IS NULL OR v_withhold='gift_refunded') AND EXISTS (
       SELECT 1 FROM public.posted_gifts g JOIN public.gift_receipt_facts f
         ON f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id
        WHERE g.tenant_id=p_tenant_id AND g.donation_id=v_donation AND f.facts_version>1
          AND f.fact_reason IN ('refund','void')) THEN
    v_withhold:='receipt_superseded';
  END IF;
$check$;
BEGIN
 SELECT p.prosrc INTO STRICT body FROM pg_catalog.pg_proc p
  WHERE p.oid='public.mail_delivery_claim(uuid,uuid,text,jsonb,text,text,boolean)'::regprocedure;
 IF pg_catalog.strpos(body,guard)=0 THEN
   IF pg_catalog.array_length(pg_catalog.string_to_array(body,anchor),1)<>2 THEN
     RAISE EXCEPTION 'Unrecognized mail claim decision';
   END IF;
   EXECUTE pg_catalog.format($ddl$CREATE OR REPLACE FUNCTION public.mail_delivery_claim(
     p_tenant_id uuid,p_id uuid,p_request_digest text,p_consent jsonb DEFAULT NULL,
     p_refusal_message text DEFAULT NULL,p_withhold text DEFAULT NULL,p_take_up boolean DEFAULT false)
     RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS %L$ddl$,
     pg_catalog.replace(body,anchor,guard||anchor));
 END IF;
END $upgrade$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.defer_payment_event(p_tenant_id uuid, p_event_id uuid, p_attempt integer)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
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

  IF v_intake IS NOT NULL THEN
    SELECT l.task_id
      INTO v_task
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
     WHERE l.tenant_id = p_tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_intake::TEXT
       AND t.status IN ('open','in_progress')
       AND (t.issue_type='payment_event_deferred' OR (t.issue_type='payment_refund_review' AND v_event.event_type NOT LIKE 'charge.dispute.%'))
     ORDER BY t.created_at, t.id
     LIMIT 1;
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
      'Refund or dispute waiting for a decision',
      pg_catalog.format(
        'Stripe event %s (%s, account %s, livemode %s) names PaymentIntent %s, intake %s. It changed no money row: connected refunds and disputes are applied from WP8c.',
        v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id, v_event.livemode,
        COALESCE(v_pi, 'none'), COALESCE(v_intake::TEXT, 'unknown')
      ),
      'open',
      'high',
      'payments',
      'payment_event_deferred',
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
CREATE OR REPLACE FUNCTION tenant_guard.claim_deferred_refund(p_tenant_id uuid,p_event_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE e record; winning integer;
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 SELECT s.id,s.processing_status,s.event_type,s.process_attempts,s.processing_outcome,s.next_attempt_at INTO e
 FROM public.stripe_connect_events s WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Refund event unavailable' USING ERRCODE='42501'; END IF;
 IF e.processing_status<>'deferred' OR e.processing_outcome->>'outcome'='needs_review' OR NOT(e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%') THEN
   RETURN pg_catalog.jsonb_build_object('claimed',false,'terminal',true); END IF;
 IF e.processing_outcome ? 'refund_attempt' AND e.next_attempt_at>pg_catalog.clock_timestamp() THEN
   RETURN pg_catalog.jsonb_build_object('claimed',false,'terminal',false); END IF;
 winning:=e.process_attempts+1;
 UPDATE public.stripe_connect_events s SET process_attempts=winning,next_attempt_at=pg_catalog.clock_timestamp()+interval '120 seconds',
   processing_outcome=COALESCE(s.processing_outcome,'{}')||pg_catalog.jsonb_build_object('outcome','refund_claimed','refund_attempt',winning)
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
 RETURN pg_catalog.jsonb_build_object('claimed',true,'attempt',winning);
END $$;

CREATE OR REPLACE FUNCTION tenant_guard.reduce_deferred_refund(p_tenant_id uuid,p_event_id uuid,p_attempt integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE e record; obj jsonb; items jsonb; item jsonb; pi text; intake uuid; stage uuid; result text;
  review boolean; wait_again boolean; partial boolean; task uuid; posting jsonb; awaiting_post boolean; known bigint; observed bigint;
BEGIN
 PERFORM tenant_guard.enter(p_tenant_id);
 SELECT s.id,s.provider_account_id,s.livemode,s.processing_status,s.process_attempts,s.processing_outcome,
   s.next_attempt_at,s.raw_payload,s.event_created_at,s.event_type INTO e FROM public.stripe_connect_events s
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id FOR NO KEY UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Refund event unavailable' USING ERRCODE='42501'; END IF;
 review:=false; wait_again:=false; partial:=false; awaiting_post:=false; observed:=0;
 IF (p_attempt=e.process_attempts AND (e.processing_outcome->>'refund_attempt')::int=p_attempt) IS NOT TRUE THEN
   RAISE EXCEPTION 'Refund attempt changed' USING ERRCODE='55000'; END IF;
 IF e.processing_status='processed' THEN RETURN e.processing_outcome; END IF;
 IF (e.processing_status='deferred' AND e.processing_outcome->>'outcome'='refund_claimed' AND e.next_attempt_at>pg_catalog.clock_timestamp()
   AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')) IS NOT TRUE THEN
   RAISE EXCEPTION 'Refund claim expired' USING ERRCODE='55000'; END IF;
 obj:=e.raw_payload->'data'->'object'; pi:=obj->>'payment_intent';
 SELECT d.id INTO intake FROM public.donations d WHERE d.tenant_id=p_tenant_id AND d.provider_account_ref=e.provider_account_id
   AND d.livemode=e.livemode AND d.stripe_payment_intent_id=pi;
 SELECT s.id INTO stage FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.donation_id=intake;
 -- Lock the delivery rows before locking the stage, the same order as mail_delivery_claim.
 PERFORM l.id FROM public.email_send_logs l WHERE l.tenant_id=p_tenant_id AND l.staged_gift_id=stage
   AND l.purpose IN ('receipt','updated_receipt') ORDER BY l.id FOR NO KEY UPDATE;
 PERFORM d.id FROM public.donations d WHERE d.id=intake AND d.tenant_id=p_tenant_id AND d.provider_account_ref=e.provider_account_id AND d.livemode=e.livemode AND d.stripe_payment_intent_id=pi FOR NO KEY UPDATE;
 IF NOT FOUND THEN intake:=NULL; END IF;
 PERFORM s.id FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.id=stage FOR NO KEY UPDATE;
 task:=(e.processing_outcome->>'task_id')::uuid;
 IF (e.raw_payload->>'account'=e.provider_account_id AND e.raw_payload->'livemode'=pg_catalog.to_jsonb(e.livemode)
   AND e.raw_payload->>'type'=e.event_type) IS NOT TRUE THEN review:=true;
 ELSIF e.event_type IN ('refund.created','refund.updated','charge.refund.updated') AND obj->>'object'='refund' AND obj->>'status'='succeeded' AND EXISTS(
   SELECT 1 FROM private.legacy_refund_effects f WHERE f.tenant_id=p_tenant_id AND f.payment_intent=pi AND f.refund_id=obj->>'id'
     AND f.account=e.provider_account_id AND f.livemode=e.livemode AND f.currency=obj->>'currency' AND pg_catalog.to_jsonb(f.amount)=obj->'amount'
 ) THEN result:='already_recorded';
 ELSIF EXISTS(SELECT 1 FROM private.legacy_refund_effects f WHERE f.tenant_id=p_tenant_id AND f.payment_intent=pi
    AND (f.account IS NULL OR (f.account=e.provider_account_id AND f.livemode=e.livemode))
    AND (f.refund_id=obj->>'id' OR (e.event_type='charge.refunded' AND f.refund_id IN
        (SELECT v->>'id' FROM pg_catalog.jsonb_array_elements(CASE WHEN pg_catalog.jsonb_typeof(obj->'refunds'->'data')='array'
         THEN obj->'refunds'->'data' ELSE '[]'::jsonb END) v)))) THEN review:=true;
 ELSIF intake IS NULL THEN wait_again:=true;
 ELSE
   IF e.event_type='charge.refunded' THEN
     IF obj->>'object' IS DISTINCT FROM 'charge' THEN review:=true; END IF;
     items:=obj->'refunds'->'data';
     IF pg_catalog.jsonb_typeof(items) IS DISTINCT FROM 'array' THEN items:='[]'; END IF;
   ELSE items:=pg_catalog.jsonb_build_array(obj); END IF;
   FOR item IN SELECT value FROM pg_catalog.jsonb_array_elements(items) WHERE NOT review LOOP
     result:=private.apply_signed_refund(p_tenant_id,p_event_id,item,intake,pi);
     review:=review OR result='needs_review';
     wait_again:=wait_again OR result='waiting_for_payment';
     partial:=partial OR result='confirmed';
     IF result='confirmed' THEN observed:=observed+(item->>'amount')::bigint;
     ELSIF result='reinstated' THEN observed:=observed-(item->>'amount')::bigint; END IF;
   END LOOP;
   IF e.event_type='charge.refunded' THEN
     SELECT COALESCE(sum(f.amount),0) INTO known FROM private.gift_refunds f WHERE f.tenant_id=p_tenant_id
       AND f.donation_id=intake AND f.state='confirmed';
     wait_again:=wait_again OR (obj->>'amount_refunded' ~ '^[0-9]{1,15}$' AND known>=(obj->>'amount_refunded')::bigint) IS NOT TRUE;
   END IF;
 END IF;
 IF observed<>0 THEN
   INSERT INTO public.payment_observations(tenant_id,donation_id,event_id,provider_account_ref,livemode,payment_object_id,
     effect_kind,provider_created_at,amount,currency)
   SELECT p_tenant_id,intake,p_event_id,e.provider_account_id,e.livemode,pi,CASE WHEN observed>0 THEN 'refund_confirmed' ELSE 'refund_failed' END,
     e.event_created_at,abs(observed),d.currency FROM public.donations d WHERE d.id=intake AND d.tenant_id=p_tenant_id
   ON CONFLICT(event_id) DO NOTHING;
 END IF;
 UPDATE public.stripe_connect_events s SET processing_status=CASE WHEN wait_again OR review THEN 'deferred' ELSE 'processed' END,
   processing_outcome=s.processing_outcome||pg_catalog.jsonb_build_object('outcome',CASE WHEN review THEN 'needs_review'
     WHEN wait_again THEN 'waiting_for_evidence' ELSE 'applied' END),
   next_attempt_at=pg_catalog.clock_timestamp()+interval '30 minutes',updated_at=pg_catalog.clock_timestamp()
 WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
 IF NOT wait_again AND NOT review AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f
     WHERE f.tenant_id=p_tenant_id AND f.donation_id=intake AND
       (f.state='pending' OR (f.state='failed' AND NOT EXISTS (SELECT 1 FROM public.posted_gifts g
         WHERE g.tenant_id=f.tenant_id AND g.donation_id=f.donation_id)))) AND NOT EXISTS (
   SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s ON s.id::text=l.record_id AND s.tenant_id=l.tenant_id
   WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.processing_status='deferred'
 ) THEN
   UPDATE public.mission_control_tasks t SET issue_type='payment_refund_review' WHERE t.tenant_id=p_tenant_id AND t.id=task
    AND t.issue_type='payment_event_deferred';
   IF partial AND EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.id=stage AND s.status NOT IN ('refunded','voided','failed','posted')) AND NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=p_tenant_id AND g.staged_gift_id=stage) THEN
     posting:=tenant_guard.auto_post_staged_gift(p_tenant_id,stage);
   END IF;
 ELSIF task IS NOT NULL THEN
   UPDATE public.mission_control_tasks t SET issue_type='payment_event_deferred' WHERE t.tenant_id=p_tenant_id AND t.id=task AND t.issue_type='payment_refund_review';
 END IF;
 IF partial AND (posting->>'outcome' IN ('posted','already_posted')) IS NOT TRUE AND EXISTS(
   SELECT 1 FROM public.staged_gifts s WHERE s.tenant_id=p_tenant_id AND s.id=stage
      AND s.status NOT IN ('posted','refunded','failed','voided')) THEN
   SELECT sum(f.amount) INTO known FROM private.gift_refunds f
    WHERE f.tenant_id=p_tenant_id AND f.donation_id=intake AND f.state='confirmed' AND NOT f.posted;
   UPDATE public.donations d SET refund_amount=known,refunded_at=now()
    WHERE d.tenant_id=p_tenant_id AND d.id=intake AND known BETWEEN 1 AND d.amount-1;
   IF FOUND AND NOT review AND NOT wait_again THEN
     awaiting_post:=true;
     UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
       'Confirmed refund of %s minor units. Review and post the remaining gift.',known)
      WHERE t.tenant_id=p_tenant_id AND t.id=task;
     UPDATE public.stripe_connect_events s SET processing_outcome=s.processing_outcome||'{"outcome":"awaiting_staff_posting"}'::jsonb
      WHERE s.tenant_id=p_tenant_id AND s.id=p_event_id;
   END IF;
 END IF;
 RETURN pg_catalog.jsonb_build_object('outcome',CASE WHEN review THEN 'needs_review' WHEN wait_again THEN 'waiting_for_evidence' WHEN awaiting_post THEN 'awaiting_staff_posting' ELSE 'applied' END);
END $$;

CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(p_tenant_id uuid, p_staged_gift_id uuid, p_expected_updated_at timestamp with time zone, p_idempotency_key uuid, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_workers UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
         d.legal_entity_id,
         d.payment_account_binding_id,
         d.provider_account_ref,
         d.livemode,
         d.stripe_payment_intent_id,
         d.is_anonymous,
         d.gift_date,
         d.created_at,
         d.refund_amount,
         d.site_id,
         d.entry_surface,
         d.source_code_id
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR (COALESCE(v_donation.refund_amount,0)>0 AND NOT (
       v_donation.refund_amount<v_gift.amount AND v_donation.refund_amount=(
         SELECT COALESCE(sum(f.amount),0) FROM private.gift_refunds f WHERE f.tenant_id=v_ctx.tenant_id
          AND f.donation_id=v_donation.id AND f.state='confirmed' AND NOT f.posted))) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
       AND NOT EXISTS (SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=r.tenant_id
         AND f.donation_id=r.donation_id AND f.account=v_donation.provider_account_ref AND f.livemode=v_donation.livemode
         AND f.refund_id=r.provider_reference_id AND f.amount=r.requested_amount AND f.state='confirmed'
         AND NOT f.posted AND r.provider_outcome->>'status'='succeeded')
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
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
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
    INTO v_workers
    FROM (
      SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
    ) AS w
   WHERE w.missionary_id IS NOT NULL;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id IN (
        SELECT m.party_id
          FROM public.missionaries AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.id = ANY (v_workers)
      )
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.posted_gifts (
    tenant_id,
    donation_id,
    staged_gift_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    payment_account_binding_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    site_id,
    entry_surface,
    source_code_id,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id,
    auto_posting_policy_version,
    posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_donation.id,
    p_staged_gift_id,
    'donation:' || v_donation.id::TEXT,
    'online_intake',
    v_gift.donor_id,
    v_gift.legal_entity_id,
    v_donation.payment_account_binding_id,
    COALESCE(v_donation.is_anonymous, false),
    v_gift.amount,
    v_fee_total,
    v_gift.currency,
    v_gift_date,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
    v_now
  )
  RETURNING id INTO v_posted_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    v_lines_snapshot := private.receipt_fact_lines(v_ctx.tenant_id, p_staged_gift_id);

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_gift.legal_entity_id,
      2,
      v_now
    )
    ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
      SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
          updated_at = v_now
    RETURNING next_number - 1 INTO v_receipt_number;

    INSERT INTO public.gift_receipt_facts (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      donor_id,
      receipt_number,
      facts_version,
      fact_reason,
      donor_legal_name,
      donor_address,
      issuer_legal_name,
      issuer_country_code,
      issuer_tax_id,
      currency,
      gift_date,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_gift.amount,
      v_gift.amount,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.request_contribution_change(p_tenant_id uuid,p_gift_id uuid,p_action text,p_proposal jsonb,p_reason text,p_confirmed boolean,p_key uuid,p_direct boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path='' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_gift record;
  v_required boolean;
  v_req record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id,'contributions.request_corrections');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.request_corrections');
  IF p_action='refund' THEN PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.run_refunds'); END IF;
  IF p_direct IS TRUE AND p_action IS DISTINCT FROM 'refund' THEN
    PERFORM tenant_guard.lock_live_assignment(v_ctx,'contributions.apply_corrections');
  END IF;
  v_reason := private.confirm_contribution_change(p_reason,p_confirmed);
  SELECT g.id,g.legal_entity_id,g.posting_kind,g.currency INTO v_gift FROM public.posted_gifts g
    WHERE g.tenant_id=v_ctx.tenant_id AND g.id=p_gift_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE='P0002'; END IF;
  IF p_key IS NULL OR p_direct IS NULL OR pg_catalog.jsonb_typeof(p_proposal) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Invalid change request.' USING ERRCODE='22023';
  END IF;
  IF p_action='designation_correction' AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string' THEN
    p_proposal := pg_catalog.jsonb_set(p_proposal,'{designation}',
      pg_catalog.to_jsonb(pg_catalog.btrim(p_proposal->>'designation',E' \t\n\r\u000B\f\u0085\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF')));
  END IF;
  IF NOT p_direct THEN
    SELECT r.id,r.status,r.posted_gift_id,r.action_type,r.payload,r.reason INTO v_req
      FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id
        AND r.requester_assignment_id=v_ctx.assignment_id AND r.request_command_id=p_key;
    IF FOUND THEN
      IF (v_req.posted_gift_id,v_req.action_type,v_req.payload,v_req.reason) IS DISTINCT FROM
         (p_gift_id,p_action,p_proposal,v_reason) THEN
        RAISE EXCEPTION 'Request key already belongs to another proposal.' USING ERRCODE='23505';
      END IF;
      RETURN pg_catalog.jsonb_build_object('id',v_req.id,'status',pg_catalog.substr(v_req.status,10));
    END IF;
  END IF;
  IF (CASE
      WHEN p_action IN ('amount_correction','refund') THEN
        p_proposal - 'amountCents' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'amountCents')='number'
        AND (p_proposal->>'amountCents') ~ '^[1-9][0-9]{0,14}$'
        AND (p_action <> 'refund' OR v_gift.posting_kind='online_intake')
      WHEN p_action='fund_correction' THEN
        p_proposal - 'fundId' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'fundId')='string'
        AND EXISTS (SELECT 1 FROM public.funds f WHERE f.tenant_id=v_ctx.tenant_id
                    AND f.legal_entity_id=v_gift.legal_entity_id AND f.is_active AND NOT f.is_reserved_fee_cover AND f.currency=v_gift.currency AND f.id=(p_proposal->>'fundId')::uuid)
      WHEN p_action='designation_correction' THEN
        p_proposal - 'designation' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'designation')='string'
        AND pg_catalog.char_length(p_proposal->>'designation') BETWEEN 1 AND 200
      WHEN p_action='anonymity_correction' THEN
        p_proposal - 'anonymous' = '{}'::jsonb AND pg_catalog.jsonb_typeof(p_proposal->'anonymous')='boolean'
      WHEN p_action='imported_void' THEN
        p_proposal='{}'::jsonb AND v_gift.posting_kind='import'
      ELSE false END) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid proposed change for this gift.' USING ERRCODE='22023';
  END IF;

  IF p_direct THEN
    SELECT p_action=ANY(p.stronger_approval_categories) OR
      (p.ownership_mode<>'no_approval_required' AND NOT p_action=ANY(p.suppressed_gates))
      INTO v_required FROM public.contribution_approval_policies p WHERE p.tenant_id=v_ctx.tenant_id FOR SHARE;
    RETURN pg_catalog.jsonb_build_object('status',CASE WHEN COALESCE(v_required,true) THEN 'approval_required' ELSE 'execution_unavailable' END);
  END IF;

  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,requester_assignment_id,
    request_command_id,requested_by_profile_id,action_type,payload,reason,status,source_surface)
  VALUES (v_ctx.tenant_id,v_gift.id,v_ctx.assignment_id,p_key,v_ctx.actor_id,p_action,p_proposal,v_reason,'decision_pending','api')
  ON CONFLICT (tenant_id,requester_assignment_id,request_command_id) WHERE posted_gift_id IS NOT NULL DO NOTHING;

  SELECT r.id,r.status,r.posted_gift_id,r.action_type,r.payload,r.reason INTO STRICT v_req
    FROM public.contribution_correction_requests r WHERE r.tenant_id=v_ctx.tenant_id
      AND r.requester_assignment_id=v_ctx.assignment_id AND r.request_command_id=p_key;
  IF (v_req.posted_gift_id,v_req.action_type,v_req.payload,v_req.reason) IS DISTINCT FROM
     (p_gift_id,p_action,p_proposal,v_reason) THEN
    RAISE EXCEPTION 'Request key already belongs to another proposal.' USING ERRCODE='23505';
  END IF;
  RETURN pg_catalog.jsonb_build_object('id',v_req.id,'status',pg_catalog.substr(v_req.status,10));
END $$;

CREATE OR REPLACE FUNCTION tenant_guard.run_local_giving_reconciliation(p_tenant_id uuid, p_after uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $fn$
DECLARE
  v_ctx tenant_guard.command_context;
  v_keys uuid[];
  v_result jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.gifts.manage');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Active assignment required.' USING ERRCODE='42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'admin.gifts.manage');

  IF p_after IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based' AND d.id = p_after
  ) THEN
    RAISE EXCEPTION 'Reconciliation cursor not found.' USING ERRCODE = 'P0002';
  END IF;

  -- The extra key signals another page. Only the first fifty reach the evidence query.
  v_keys := ARRAY(
    SELECT d.id FROM public.donations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.intake_format = 'line_based'
       AND d.id >= COALESCE(p_after, '00000000-0000-0000-0000-000000000000'::uuid)
       AND (p_after IS NULL OR d.id > p_after)
     ORDER BY d.id LIMIT 51
  );

  SELECT pg_catalog.jsonb_build_object(
    'runId', NULL,
    'status', CASE WHEN count(paid.reason) = 0 THEN 'succeeded' ELSE 'failed' END,
    'nextCursor', CASE WHEN cardinality(v_keys) = 51 THEN v_keys[50] END,
    'checkedCounts', pg_catalog.jsonb_build_object(
      'intakes', least(cardinality(v_keys), 50), 'paid', count(*),
      'staged', count(paid.stage_id), 'posted', count(paid.posted_id)),
    'findings', COALESCE(pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object('donationId', paid.id, 'reason', paid.reason) ORDER BY paid.id
    ) FILTER (WHERE paid.reason IS NOT NULL), '[]'::jsonb)
  ) INTO v_result
  FROM (
    SELECT p.id, s.id AS stage_id, g.id AS posted_id,
           CASE WHEN s.id IS NULL THEN 'paid_not_staged'
                WHEN s.status = 'posted' AND g.id IS NULL THEN 'posted_stage_without_posted_gift'
                WHEN g.id IS NOT NULL AND (g.staged_gift_id IS DISTINCT FROM s.id OR s.status <> 'posted')
                  THEN 'posted_gift_stage_mismatch'
           END AS reason
      FROM public.donations AS p
      LEFT JOIN public.staged_gifts AS s
        ON s.tenant_id = p.tenant_id AND s.donation_id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = p.tenant_id AND g.donation_id = p.id
     WHERE p.tenant_id = v_ctx.tenant_id AND p.id = ANY(v_keys[1:50])
       AND (EXISTS (
         SELECT 1 FROM public.payment_observations AS o
          WHERE o.tenant_id = p.tenant_id AND o.donation_id = p.id AND o.effect_kind = 'succeeded'
            AND o.provider_account_ref = p.provider_account_ref AND o.livemode = p.livemode
            AND o.payment_object_id = p.stripe_payment_intent_id
       ) OR EXISTS (
         -- These matched successes leave a case before the applier writes an observation.
         SELECT 1 FROM public.payment_event_cases AS c
         JOIN public.stripe_connect_events AS e ON e.tenant_id = c.tenant_id AND e.id = c.event_id
          WHERE c.tenant_id = p.tenant_id AND c.donation_id = p.id
            AND c.kind IN ('paid_after_abandon','paid_while_parked')
            AND (p.stripe_payment_intent_id IS NULL OR c.payment_object_id = p.stripe_payment_intent_id)
            AND e.provider_account_id = p.provider_account_ref AND e.livemode = p.livemode
            AND e.event_type = 'payment_intent.succeeded'
       ))
  ) AS paid;
  RETURN v_result;
END;
$fn$;

REVOKE ALL ON FUNCTION tenant_guard.claim_deferred_refund(uuid,uuid),tenant_guard.reduce_deferred_refund(uuid,uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.claim_deferred_refund(uuid,uuid),tenant_guard.reduce_deferred_refund(uuid,uuid,integer) TO service_role;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.claim_deferred_refund(p_event_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE tenant uuid;
BEGIN
 SELECT e.tenant_id INTO tenant FROM public.stripe_connect_events e WHERE e.id=p_event_id;
 IF tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor'); END IF;
 RETURN tenant_guard.claim_deferred_refund(tenant,p_event_id);
END $$;
REVOKE ALL ON FUNCTION public.claim_deferred_refund(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.claim_deferred_refund(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.reduce_deferred_refund(p_event_id uuid,p_attempt integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path='' AS $$
DECLARE tenant uuid;
BEGIN
 SELECT e.tenant_id INTO tenant FROM public.stripe_connect_events e WHERE e.id=p_event_id;
 IF tenant IS NULL THEN RETURN pg_catalog.jsonb_build_object('outcome','unknown_anchor'); END IF;
 RETURN tenant_guard.reduce_deferred_refund(tenant,p_event_id,p_attempt);
END $$;
REVOKE ALL ON FUNCTION public.reduce_deferred_refund(uuid,integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.reduce_deferred_refund(uuid,integer) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
