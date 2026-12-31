-- Restore the earlier staff record, correction and preview functions.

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
    SELECT updated, original FROM (VALUES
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

DO $patch$
DECLARE
  target regprocedure;
  before_text text;
  after_text text;
  definition text;
BEGIN
  FOR target, before_text, after_text IN
    SELECT routine, updated, original FROM (VALUES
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
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before_text)) <> 2 THEN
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
    SELECT routine, updated, original FROM (VALUES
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
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, before_text)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, before_text, after_text);
  END LOOP;
END
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.online_gift_payment(uuid,uuid,bigint);

NOTIFY pgrst, 'reload schema';
COMMIT;
