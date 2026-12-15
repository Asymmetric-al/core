-- AL-2681. Two orders in tenant_guard.resolve_gift_hold, as
-- 20270202010000_al2681_returned_gift_closing_state.sql left it:
--   1. A retry of a hold that is already resolved answers
--      'gift_hold_already_resolved' (55000) before the closed-gift check, so
--      staff who retry after the gift closed read "already resolved". An open
--      hold on a closed gift is still refused with
--      'staged_gift_refunded_or_closed' (23514) and stays open.
--   2. The open holds are counted first, and a gift whose whole amount went
--      back closes only when the hold just resolved was its last open one. A
--      gift with two open holds stays in review, with open_holds 1, after the
--      first; resolving the second closes it, with open_holds 0. A gift with
--      one open hold closes in the same call, as before.
-- EXPAND-EXCEPTION: The final REVOKE removes only this transaction's temporary CREATE grant on tenant_guard. The role keeps USAGE and every function privilege it had. issue=AL-2681
--
-- Patched by text, each target proved to occur exactly once, as
-- tenant_guard: no function is replaced whole, and every mark (volatility,
-- PARALLEL, SECURITY, search path, owner, grants) stays as the catalog has
-- it. No row changes and no lock order changes (D, S, H, then the helper
-- re-takes D and S).
--
-- Down: run rollback_20270210010000_al2681_returned_gift_closing_follow_up.sql
-- before rollback_20270202010000_al2681_returned_gift_closing_state.sql. It
-- puts both orders back by the same exactly-once proof.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  target regprocedure := 'tenant_guard.resolve_gift_hold(uuid,uuid,text)'::regprocedure;
  body text := pg_catalog.pg_get_functiondef(target);
  original text[] := ARRAY[
    $old$  IF v_gift.status IN ('refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514',
            DETAIL = 'This gift is closed. Its holds stay as evidence.';
  END IF;

  IF v_hold.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'gift_hold_already_resolved'
      USING ERRCODE = '55000',
            DETAIL = 'This gift hold is resolved.';
  END IF;
$old$,
    $old$  -- A gift whose whole amount went back before this hold was resolved
  -- closes now instead of waiting for a posting that must refuse it.
  PERFORM private.settle_returned_staged_gift(v_ctx.tenant_id, v_payment, 'hold_resolved', v_ctx.actor_id);

  SELECT pg_catalog.count(*)
    INTO v_open
    FROM public.staged_gift_holds AS h
   WHERE h.tenant_id = v_ctx.tenant_id
     AND h.staged_gift_id = v_hold.staged_gift_id
     AND h.resolved_at IS NULL;
$old$
  ];
  revised text[] := ARRAY[
    $new$  IF v_hold.resolved_at IS NOT NULL THEN
    RAISE EXCEPTION 'gift_hold_already_resolved'
      USING ERRCODE = '55000',
            DETAIL = 'This gift hold is resolved.';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed') THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514',
            DETAIL = 'This gift is closed. Its holds stay as evidence.';
  END IF;
$new$,
    $new$  SELECT pg_catalog.count(*)
    INTO v_open
    FROM public.staged_gift_holds AS h
   WHERE h.tenant_id = v_ctx.tenant_id
     AND h.staged_gift_id = v_hold.staged_gift_id
     AND h.resolved_at IS NULL;

  -- A gift whose whole amount went back before its last open hold was
  -- resolved closes now instead of waiting for a posting that must refuse it.
  IF v_open = 0 THEN
    PERFORM private.settle_returned_staged_gift(v_ctx.tenant_id, v_payment, 'hold_resolved', v_ctx.actor_id);
  END IF;
$new$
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
$patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
