-- Down for 20270202010000_al2681_returned_gift_closing_state.sql. Restores the
-- previous bodies of private.apply_refund_evidence, private.queue_receipt_resend,
-- platform.set_tenant_status, tenant_guard.reduce_deferred_dispute,
-- tenant_guard.resolve_gift_hold and tenant_guard.auto_post_staged_gift by the
-- same exactly-once proof, then drops the staff command and the four helpers.
-- Run rollback_20270210010000_al2681_returned_gift_closing_follow_up.sql
-- first. An unposted line-based gift voided for a lost dispute goes back to
-- 'needs_review' with the reason 'held', the state the previous release
-- left it in, with one audit_logs entry (trigger 'rollback', no actor), so a
-- dispute won afterwards can still be posted: nothing before this migration
-- wrote 'voided' on such a gift, and the restored bodies never reopen it.
-- Every other closed or reopened gift keeps its status, and every gift keeps
-- its audit_logs entries. Run as the migrating postgres role.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $restore$
DECLARE
  target regprocedure := 'private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $new$cash record; listed boolean; settled text;$new$,
    $new$   -- The posting path's sums close or reopen the unposted gift.
   settled:=private.settle_returned_staged_gift(p_tenant,p_donation,CASE WHEN delta<0 THEN 'refund_failed' ELSE 'refund_confirmed' END);
   IF total=d.amount OR settled IN ('refunded','voided') OR delta<0 OR COALESCE(d.refund_amount,0)>0 THEN$new$
  ];
  revised text[] := ARRAY[
    $old$cash record; listed boolean;$old$,
    $old$   IF total=d.amount OR EXISTS(SELECT 1 FROM public.staged_gifts s WHERE s.id=stage AND s.tenant_id=p_tenant AND s.status='refunded') THEN
     UPDATE public.staged_gifts s SET status=CASE WHEN total=d.amount THEN 'refunded' ELSE 'needs_review' END,
       review_reason=CASE WHEN total<>d.amount THEN 'Refund failed after confirmation' ELSE s.review_reason END
      WHERE s.tenant_id=p_tenant AND s.id=stage;
   END IF;
   IF total=d.amount OR delta<0 OR COALESCE(d.refund_amount,0)>0 THEN$old$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$restore$;

DO $restore$
DECLARE
  target regprocedure := 'private.queue_receipt_resend(tenant_guard.command_context,uuid,uuid,uuid,text,text,jsonb)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  new_text text := $new$  IF v_gift.status NOT IN ('posted', 'refunded')
     OR (v_gift.status = 'refunded'
         AND NOT private.receipt_resend_has_source(p_ctx.tenant_id, p_staged_gift_id)) THEN
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, new_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, new_text, $old$  IF v_gift.status NOT IN ('posted', 'refunded') THEN
$old$);
END
$restore$;

DO $restore$
DECLARE
  target regprocedure := 'platform.set_tenant_status(uuid,text,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $new$sg.status IN ('refunded', 'voided') AND NOT EXISTS ($new$,
    $new$(gd.status = 'lost' AND NOT gd.loss_posted
                 AND NOT private.returned_staged_gift_closed(gd.tenant_id, gd.donation_id)))$new$
  ];
  revised text[] := ARRAY[
    $old$sg.status = 'refunded' AND NOT EXISTS ($old$,
    $old$(gd.status = 'lost' AND NOT gd.loss_posted))$old$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$restore$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $restore$
DECLARE
  target regprocedure := 'tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  new_text text := $new$s.status NOT IN ('posted','refunded','voided','failed');
         PERFORM private.settle_returned_staged_gift(p_tenant_id,intake.id,CASE WHEN next_state='won' THEN 'dispute_won' ELSE 'dispute_lost' END);
       END IF;$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, new_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, new_text, $old$s.status NOT IN ('posted','refunded','voided','failed');
       END IF;$old$);
END
$restore$;

DO $restore$
DECLARE
  target regprocedure := 'tenant_guard.resolve_gift_hold(uuid,uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $new$  v_open BIGINT;
  v_payment UUID;
$new$,
    $new$  -- Lock the payment before the gift, as posting and the appliers do.
  v_payment := private.lock_staged_gift_payment(v_ctx.tenant_id, v_hold.staged_gift_id);

  SELECT g.id, g.status
    INTO v_gift
$new$,
    $new$  IF v_gift.status IN ('refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514',
            DETAIL = 'This gift is closed. Its holds stay as evidence.';
  END IF;

  IF v_hold.resolved_at IS NOT NULL THEN
$new$,
    $new$  -- A gift whose whole amount went back before this hold was resolved
  -- closes now instead of waiting for a posting that must refuse it.
  PERFORM private.settle_returned_staged_gift(v_ctx.tenant_id, v_payment, 'hold_resolved', v_ctx.actor_id);

  SELECT pg_catalog.count(*)
    INTO v_open
$new$
  ];
  revised text[] := ARRAY[
    $old$  v_open BIGINT;
$old$,
    $old$  SELECT g.id, g.status
    INTO v_gift
$old$,
    $old$  IF v_hold.resolved_at IS NOT NULL THEN
$old$,
    $old$  SELECT pg_catalog.count(*)
    INTO v_open
$old$
  ];
BEGIN
  FOR i IN 1..pg_catalog.array_length(original, 1) LOOP
    IF pg_catalog.cardinality(pg_catalog.string_to_array(body, original[i])) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    body := pg_catalog.replace(body, original[i], revised[i]);
  END LOOP;
  EXECUTE body;
END
$restore$;

DO $restore$
DECLARE
  target regprocedure := 'tenant_guard.auto_post_staged_gift(uuid,uuid)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  new_text text := $new$      'Unmatched pre-posted refund amount.'
    ) THEN
      PERFORM private.settle_returned_staged_gift(p_tenant_id, v_donation_id, 'auto_post');
$new$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(body, new_text)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(body, new_text, $old$      'Unmatched pre-posted refund amount.'
    ) THEN
$old$);
END
$restore$;

DROP FUNCTION tenant_guard.close_returned_staged_gift(uuid, uuid);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.close_returned_staged_gift(uuid, uuid);
DROP FUNCTION private.returned_staged_gift_closed(uuid, uuid);
DROP FUNCTION private.receipt_resend_has_source(uuid, uuid);
DROP FUNCTION private.lock_staged_gift_payment(uuid, uuid);
DROP FUNCTION private.settle_returned_staged_gift(uuid, uuid, text, uuid);

WITH reopened AS (
  UPDATE public.staged_gifts AS sg
     SET status = 'needs_review',
         review_reason = 'held',
         updated_at = pg_catalog.now()
   WHERE sg.intake_format = 'line_based'
     AND sg.status = 'voided'
     AND NOT EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = sg.tenant_id
          AND (pg.staged_gift_id = sg.id OR pg.donation_id = sg.donation_id)
     )
     AND EXISTS (
       SELECT 1
         FROM public.gift_disputes AS gd
        WHERE gd.tenant_id = sg.tenant_id
          AND gd.donation_id = sg.donation_id
          AND gd.status = 'lost'
          AND NOT gd.loss_posted
     )
  RETURNING sg.tenant_id, sg.id, sg.donation_id
)
INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
SELECT r.tenant_id,
       NULL,
       'staged_gift_reopened_after_reversal',
       'staged_gift',
       r.id::text,
       pg_catalog.jsonb_build_object(
         'donation_id', r.donation_id,
         'previous_status', 'voided',
         'status', 'needs_review',
         'refunded_cents', (
           SELECT COALESCE(pg_catalog.sum(gf.amount), 0)::bigint
             FROM private.gift_refunds AS gf
            WHERE gf.tenant_id = r.tenant_id
              AND gf.donation_id = r.donation_id
              AND gf.state = 'confirmed'
              AND NOT gf.posted
         ),
         'disputed_cents', (
           SELECT COALESCE(pg_catalog.sum(gd.amount_cents), 0)::bigint
             FROM public.gift_disputes AS gd
            WHERE gd.tenant_id = r.tenant_id
              AND gd.donation_id = r.donation_id
              AND gd.status = 'lost'
              AND NOT gd.loss_posted
         ),
         'trigger', 'rollback'
       )
  FROM reopened AS r;

NOTIFY pgrst, 'reload schema';
COMMIT;
