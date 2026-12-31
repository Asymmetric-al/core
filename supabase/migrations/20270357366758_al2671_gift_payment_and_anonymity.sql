-- AL-2671: the online payment available for a correction and the current
-- anonymity choice on each gift in the staff person record.
-- Use the same lines and intake rows that passed the existing visibility checks.
-- Existing functions retain their signatures, settings and grants.
--
-- Recovery. This file runs in one transaction. A second run fails at the
-- definition check for "p.day, p.seq FROM posted AS p" and changes nothing.
-- The following read-only check is true after commit.
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--   'public.staff_crm_person_record(uuid,integer)'::regprocedure),
--   $key$'is_anonymous', l.current_anonymity$key$) > 0
--   AND pg_catalog.to_regprocedure('private.online_gift_payment(uuid,uuid,bigint)') IS NOT NULL AS committed;
-- Check ends
--
-- Down: the matching rollback file restores the earlier functions and removes the payment helper.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $patch$
DECLARE
  target CONSTANT regprocedure := 'public.staff_crm_person_record(uuid,integer)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_text text;
  after_text text;
BEGIN
  FOR before_text, after_text IN
    SELECT original, updated FROM (VALUES
      ($old$AS missionary_id, l.amount AS cents$old$,
       $new$AS missionary_id, l.amount AS cents, h.is_anonymous$new$),
      ($old$v.missionary_id, GREATEST(0, v.effective_amount_cents)$old$,
       $new$v.missionary_id, GREATEST(0, v.effective_amount_cents), v.is_anonymous$new$),
      ($old$SELECT h.*, s.cents$old$,
       $new$SELECT h.*, s.cents, s.current_anonymity$new$),
      ($old$SELECT l.id, pg_catalog.sum(l.cents)::bigint AS cents$old$,
       $new$SELECT l.id, pg_catalog.sum(l.cents)::bigint AS cents, pg_catalog.bool_or(l.is_anonymous) AS current_anonymity$new$),
      ($old$d.created_at AS seq, d.intake_format$old$,
       $new$d.created_at AS seq, d.intake_format, d.is_anonymous IS TRUE AS current_anonymity$new$),
      ($old$p.day, p.seq FROM posted AS p$old$,
       $new$p.day, p.seq, p.current_anonymity FROM posted AS p$new$),
      ($old$i.day, i.seq FROM intake AS i$old$,
       $new$i.day, i.seq, i.current_anonymity FROM intake AS i$new$),
      ($old$SELECT c.posted, c.id,$old$,
       $new$SELECT c.posted, c.id, c.current_anonymity,$new$),
      ($old$SELECT k.place, k.id, p.donation_id$old$,
       $new$SELECT k.place, k.id, k.current_anonymity, p.donation_id$new$),
      ($old$CASE WHEN l.donation_id IS NOT NULL THEN$old$,
       $new$pg_catalog.jsonb_build_object('is_anonymous', l.current_anonymity) ||
                      CASE WHEN l.donation_id IS NOT NULL THEN$new$)
    ) AS fragments(original, updated)
  LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of % at %', target, before_text;
    END IF;
    definition := pg_catalog.replace(definition, before_text, after_text);
  END LOOP;
  EXECUTE definition;
END
$patch$;

-- The first posting is the gross paid, including any covered fee. A correction
-- changes the ledger, never the first posting. Only settled returns count here.
-- Callers that change a gift already hold its lock. A null proposal reads the
-- same figures for the form. Imports and manually recorded gifts have no limit.
CREATE FUNCTION private.online_gift_payment(p_tenant uuid, p_gift uuid, p_total bigint)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path TO ''
AS $function$
DECLARE
  paid bigint;
  refunded bigint;
  lost bigint;
  maximum bigint;
  currency_code text;
  sees_breakdown boolean;
  payment jsonb;
BEGIN
  IF pg_catalog.current_setting('app.current_tenant_id', true) IS DISTINCT FROM p_tenant::text THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  SELECT g.amount, g.currency,
         GREATEST(COALESCE(d.refund_amount, 0), COALESCE((
           SELECT pg_catalog.sum(f.amount) FROM private.gift_refunds AS f
            WHERE f.tenant_id = g.tenant_id AND f.donation_id = g.donation_id AND f.state = 'confirmed'
         ), 0)),
         COALESCE((
           SELECT pg_catalog.sum(c.amount_cents) FROM public.gift_disputes AS c
            WHERE c.tenant_id = g.tenant_id AND c.donation_id = g.donation_id AND c.status = 'lost'
         ), 0)
    INTO paid, currency_code, refunded, lost
    FROM public.posted_gifts AS g
    LEFT JOIN public.donations AS d ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
   WHERE g.tenant_id = p_tenant AND g.id = p_gift AND g.posting_kind = 'online_intake';
  IF NOT FOUND THEN RETURN NULL; END IF;

  maximum := GREATEST(0, paid - refunded - lost);
  -- Requesters need the limit. Showing the refund alongside it would let
  -- them calculate the dispute loss, even if the loss itself were hidden.
  sees_breakdown := 'contributions.apply_corrections' = ANY(
    authz.assignment_capabilities(tenant_guard.request_assignment_id())
  );
  payment := pg_catalog.jsonb_build_object(
    'currency', currency_code, 'paidCents', paid,
    'refundedCents', CASE WHEN sees_breakdown THEN refunded END,
    'lostCents', CASE WHEN sees_breakdown THEN lost END,
    'maximumCents', maximum
  );
  IF p_total > maximum THEN
    RAISE EXCEPTION 'Online gift payment limit' USING ERRCODE = 'P2671', DETAIL = payment::text;
  END IF;
  RETURN payment;
END
$function$;
REVOKE ALL ON FUNCTION private.online_gift_payment(uuid,uuid,bigint) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.online_gift_payment(uuid,uuid,bigint) TO tenant_guard;

DO $patch$
DECLARE
  target regprocedure;
  before_text text;
  after_text text;
  definition text;
BEGIN
  FOR target, before_text, after_text IN
    SELECT routine, original, updated FROM (VALUES
      ('private.amount_correction_split(uuid,uuid,bigint)'::regprocedure,
       $old$ RETURN QUERY SELECT s.line_id,s.cents-s.balance$old$,
       $new$ PERFORM private.online_gift_payment(p_tenant,p_gift,p_total);
 RETURN QUERY SELECT s.line_id,s.cents-s.balance$new$),
      ('private.write_posted_correction(tenant_guard.command_context,uuid,integer,uuid,text,jsonb,text)'::regprocedure,
       $old$  IF p_revision IS DISTINCT FROM state.revision THEN$old$,
       $new$  IF p_action='amount_correction' THEN
    PERFORM private.online_gift_payment(ctx.tenant_id,p_gift,private.proposed_cents(p_proposal));
  END IF;
  IF p_revision IS DISTINCT FROM state.revision THEN$new$)
    ) AS fragments(routine, original, updated)
  LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before_text)) <> 2
       OR pg_catalog.strpos(definition, after_text) <> 0 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, before_text, after_text);
  END LOOP;
END
$patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure;
  before_text text;
  after_text text;
  definition text;
BEGIN
  FOR target, before_text, after_text IN
    SELECT routine, original, updated FROM (VALUES
      ('tenant_guard.request_contribution_change(uuid,uuid,text,jsonb,text,boolean,uuid,boolean)'::regprocedure,
       $old$  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,$old$,
       $new$  IF p_action='amount_correction' THEN
    PERFORM private.online_gift_payment(v_ctx.tenant_id,p_gift_id,private.proposed_cents(p_proposal));
  END IF;
  INSERT INTO public.contribution_correction_requests(tenant_id,posted_gift_id,$new$),
      ('tenant_guard.read_contribution_change_approvals(uuid,uuid,boolean)'::regprocedure,
       $old$'originalAmountCents',v_gift.amount)$old$,
       $new$'originalAmountCents',v_gift.amount,
    'onlinePayment',private.online_gift_payment(v_ctx.tenant_id,v_gift.id,NULL))$new$),
      ('tenant_guard.preview_posted_gift_change(uuid,uuid,integer,text,jsonb,uuid)'::regprocedure,
       $old$    IF asked.expected_revision IS DISTINCT FROM p_revision::text THEN
      RAISE EXCEPTION 'Gift revision changed' USING ERRCODE = '40001';
    END IF;
    p_action := asked.action_type;
    p_proposal := asked.payload;$old$,
       $new$    p_proposal := asked.payload;
    p_action := asked.action_type;$new$),
      ('tenant_guard.preview_posted_gift_change(uuid,uuid,integer,text,jsonb,uuid)'::regprocedure,
       $old$  IF p_revision IS DISTINCT FROM private.posted_action_revision(ctx.tenant_id, p_gift_id) THEN$old$,
       $new$  IF p_request_id IS NOT NULL THEN
    IF p_action = 'amount_correction' THEN
      PERFORM private.online_gift_payment(ctx.tenant_id, p_gift_id, private.proposed_cents(p_proposal));
    END IF;
    IF asked.expected_revision IS DISTINCT FROM p_revision::text THEN
      RAISE EXCEPTION 'Gift revision changed' USING ERRCODE = '40001';
    END IF;
  END IF;
  IF p_revision IS DISTINCT FROM private.posted_action_revision(ctx.tenant_id, p_gift_id) THEN$new$)
    ) AS fragments(routine, original, updated)
  LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before_text)) <> 2
       OR pg_catalog.strpos(definition, after_text) <> 0 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, before_text, after_text);
  END LOOP;
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
